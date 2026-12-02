import fs from "node:fs"

import { asc, eq } from "drizzle-orm"
import { pick } from "es-toolkit"

import { STATIC_CAMERA_PROMPT, VIDEO_SETTINGS } from "@/constants"
import { db, schema } from "@/drizzle"
import { assetColumns } from "@/drizzle/table-columns"
import type { AssetInsertValues, Job } from "@/drizzle/types"
import { buildFrameCutoutGraph } from "@/libs/comfy/graphs/video"
import { assetFilePath, comfyImageName, mimeTypeOf, readPngFileSize } from "@/libs/media"
import { publishEvent } from "@/libs/queue"
import { aspectRatioOf, videoFrames, videoSize } from "@/libs/video-plan"

import { CanceledError } from "./comfy-socket"
import { currentModels, waitForComfy } from "./engine"
import {
  fetchEngineFile,
  readPodVideo,
  sendEngineFile,
  startPodVideo,
  stopPodVideo,
  type PodVideoStatus
} from "./pod"
import { runComfyGraph, type RunControl } from "./process"
import { claimGpu } from "./service"

/**
 * How often the run's progress is asked for, and how long the agent may go without answering before the
 * job is given up (a pod that went away).
 */
const POLL_MS = 1_000
const SILENCE_LIMIT_MS = 90_000

const PLACE: Engine.Place = "pod"

/**
 * Asks the pod how the run is doing until it ends, passing its progress on.
 *
 * @returns Its last status
 * @throws {Error} When the pod stops answering
 */
async function waitForRun(jobId: string, control: RunControl) {
  let lastAnswerAt = Date.now()
  let lastProgress = ""

  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
    const status = await readPodVideo()
    if (!status) {
      if (Date.now() - lastAnswerAt > SILENCE_LIMIT_MS) {
        throw new Error("The pod stopped answering while it made the video")
      }
      continue
    }
    lastAnswerAt = Date.now()

    const progress = JSON.stringify(status.progress)
    if (progress !== lastProgress && !control.isCanceled) {
      lastProgress = progress
      void publishEvent({ type: "progress", id: jobId, ...status.progress }).catch(
        () => undefined
      )
    }
    if (!status.running && status.exitCode !== null) return status
  }
}

/**
 * Why a run failed, from the last lines sd-cli printed.
 */
function describeFailure(status: PodVideoStatus) {
  const lines = status.log.filter((line) => /error|fail|out of memory/i.test(line))
  return [
    "sd-cli failed on the pod.",
    ...(lines.length > 0 ? lines : status.log.slice(-5))
  ]
    .join("\n")
    .slice(0, 2_000)
}

/**
 * Runs an Animate job: a video with sound on MiniMax-H3, made by sd-cli on the pod (through its agent),
 * from the prompt alone or starting on the job's one image.
 *
 * - The pod's other engines give its card back first: sd-cli loads its models for every run (about two
 *   minutes) and holds nothing after.
 * - Saving the frames cuts them from the video on the pod; cutting them out runs a workflow on the pod's
 *   ComfyUI afterwards (`buildFrameCutoutGraph`), whose results are the frames kept.
 *
 * @throws {CanceledError} When the run was canceled
 * @throws {Error} When a model is missing, sd-cli fails, or the pod goes away
 */
export async function runVideoJob(
  job: Job,
  params: Media.VideoParams,
  control: RunControl
) {
  const models = await currentModels(PLACE)
  const video = models.video
  if (!video) throw new Error("MiniMax-H3 and sd-cli aren't on the pod")
  if (!video.models.includes(params.model)) {
    throw new Error(`The video model ${params.model} isn't on the pod any more`)
  }

  const report = (label: string) =>
    void publishEvent({ type: "progress", id: job.id, label, value: 0, max: 0 }).catch(
      () => undefined
    )

  control.cancel = () => stopPodVideo()
  if (control.isCanceled) throw new CanceledError()

  report("Freeing the pod's GPU")
  await claimGpu(PLACE, null)

  const [input] = await db
    .select(pick(assetColumns, ["root", "path", "width", "height"]))
    .from(schema.jobInputs)
    .innerJoin(schema.assets, eq(schema.assets.id, schema.jobInputs.assetId))
    .where(eq(schema.jobInputs.jobId, job.id))
    .orderBy(asc(schema.jobInputs.position))
    .limit(1)
  if (input) {
    report("Sending the image to the pod")
    await sendEngineFile(PLACE, input)
  }

  const size = videoSize(
    params.resolution,
    input ? input.width / input.height : aspectRatioOf(params.aspect)
  )
  const shouldCutOut = params.shouldSaveFrames && params.shouldRemoveBackground

  await startPodVideo({
    job: job.id,
    prompt: params.isStaticCamera ? `${job.prompt} ${STATIC_CAMERA_PROMPT}` : job.prompt,
    model: params.model,
    textEncoder: video.textEncoder,
    vae: video.vae,
    // Left out, the soundtrack is never decoded: a silent video (old jobs have no choice, and had sound)
    audioVae: params.hasSound === false ? null : video.audioVae,
    width: size.width,
    height: size.height,
    frames: videoFrames(params.seconds),
    fps: VIDEO_SETTINGS.fps,
    steps: params.steps,
    seed: params.seed,
    startImage: input ? `${input.root}/${input.path}` : null,
    saveFrames: params.shouldSaveFrames
  })

  const status = await waitForRun(job.id, control)
  if (control.isCanceled) throw new CanceledError()
  if (status.exitCode !== 0) throw new Error(describeFailure(status))

  const [videoPath, ...framePaths] = status.files
  if (!videoPath) throw new Error("sd-cli finished without writing the video")

  report("Bringing the video back")
  await fetchEngineFile(PLACE, videoPath)
  const rows: AssetInsertValues[] = [
    await toAsset(job.id, videoPath, "video", "output", 0, size)
  ]

  if (shouldCutOut && framePaths.length > 0) {
    await waitForComfy(PLACE, () => report("Waiting for the pod's ComfyUI"))
    const built = buildFrameCutoutGraph({
      jobId: job.id,
      frames: framePaths.map((path) => comfyImageName({ root: "output", path })),
      models
    })
    rows.push(...(await runComfyGraph(PLACE, job.id, built, control)))
  } else {
    report("Bringing the frames back")
    for (const [index, path] of framePaths.entries()) {
      if (control.isCanceled) throw new CanceledError()
      await fetchEngineFile(PLACE, path)
      rows.push(await toAsset(job.id, path, "image", "frame", index, null))
    }
  }

  await db.insert(schema.assets).values(rows)
}

/**
 * An asset row for a file brought back from the pod. A picture is measured from its PNG header; the video
 * has the size it was made at.
 */
async function toAsset(
  jobId: string,
  relativePath: string,
  kind: Media.AssetKind,
  role: Media.AssetRole,
  position: number,
  size: { width: number; height: number } | null
): Promise<AssetInsertValues> {
  const filePath = assetFilePath({ root: "output", path: relativePath })
  if (!filePath) throw new Error(`A media path leaves its folder: ${relativePath}`)

  const stats = await fs.promises.stat(filePath)
  const measured = size ?? (await readPngFileSize(filePath))

  return {
    jobId,
    kind,
    role,
    root: "output",
    path: relativePath,
    mime: mimeTypeOf(relativePath) ?? "application/octet-stream",
    width: measured?.width ?? 0,
    height: measured?.height ?? 0,
    size: stats.size,
    position
  }
}
