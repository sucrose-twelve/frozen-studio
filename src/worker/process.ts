import fs from "node:fs"

import { asc, eq } from "drizzle-orm"
import { pick } from "es-toolkit"

import { db, schema } from "@/drizzle"
import { assetColumns } from "@/drizzle/table-columns"
import type { AssetInsertValues, Job } from "@/drizzle/types"
import {
  cancelPrompt,
  queuePrompt,
  type ComfyFile,
  type ComfyHistory
} from "@/libs/comfy/client"
import type { BuiltGraph, GraphOutput } from "@/libs/comfy/graphs/builder"
import { buildCutoutGraph } from "@/libs/comfy/graphs/cutout"
import { buildImageGraph } from "@/libs/comfy/graphs/image"
import { buildUpscaleGraph } from "@/libs/comfy/graphs/upscale"
import { placeOf } from "@/libs/lane"
import { assetFilePath, comfyImageName, mimeTypeOf, readPngFileSize } from "@/libs/media"
import { publishEvent } from "@/libs/queue"

import { runCaptionJob } from "./caption"
import { runChatJob } from "./chat"
import { CanceledError, clientId, watchPrompt } from "./comfy-socket"
import { currentModels } from "./engine"
import { fetchEngineFile, sendEngineFile } from "./pod"
import { claimGpu } from "./service"
import { runSpeechJob } from "./speech"
import { runVideoJob } from "./video"
import { runVoiceJob } from "./voice"

/**
 * How often an interrupt is sent again while a canceled run on ComfyUI hasn't ended (see `runComfyGraph`).
 */
const INTERRUPT_RETRY_MS = 1_000

/**
 * The job being run, shared with the control listener so a cancel request can reach whatever runs it.
 */
export type RunControl = {
  jobId: string
  /**
   * Stops the run. Set by the engine once there is something to stop; until then `isCanceled` is the
   * only signal, and the engine checks it before it starts.
   */
  cancel: (() => Promise<void>) | null
  isCanceled: boolean
}

/**
 * Whether a job runs on ComfyUI, and so has to wait for it to be up. Voice, caption and chat jobs have
 * engines of their own, and Animate runs on sd-cli (its cut-out frames, when asked, wait for ComfyUI then).
 */
export function runsOnComfy(params: Media.JobParams) {
  return params.kind === "image" || params.kind === "cutout" || params.kind === "upscale"
}

/**
 * The files a save node reported. `SaveImage` lists them under `images`; any list of `{ filename }` under
 * any key counts, so other save nodes are read the same way.
 */
function filesOf(nodeOutput: Record<string, unknown> | undefined) {
  if (!nodeOutput) return []

  const list = Object.values(nodeOutput).find(
    (value): value is ComfyFile[] =>
      Array.isArray(value) &&
      value.length > 0 &&
      typeof (value[0] as ComfyFile | null)?.filename === "string"
  )
  return list ?? []
}

export type Size = {
  width: number
  height: number
}

/**
 * Turns the files ComfyUI wrote into asset rows, in the order the save nodes listed them. Pictures are
 * measured from their PNG header; a video has the frame size its job was built with.
 */
async function collectAssets(
  place: Engine.Place,
  jobId: string,
  outputs: GraphOutput[],
  history: ComfyHistory,
  frameSize: Size | null
) {
  const rows: AssetInsertValues[] = []

  for (const output of outputs) {
    const files = filesOf(history.outputs?.[output.nodeId])

    for (const [position, file] of files.entries()) {
      const relativePath = [file.subfolder.replaceAll("\\", "/"), file.filename]
        .filter(Boolean)
        .join("/")
      const filePath = assetFilePath({ root: "output", path: relativePath })
      if (!filePath) continue

      // ComfyUI on a pod wrote it there; the app serves it from here
      await fetchEngineFile(place, relativePath)

      const stats = await fs.promises.stat(filePath)
      const size = output.kind === "video" ? frameSize : await readPngFileSize(filePath)

      rows.push({
        jobId,
        kind: output.kind,
        role: output.role,
        root: "output",
        path: relativePath,
        mime: mimeTypeOf(relativePath) ?? "application/octet-stream",
        width: size?.width ?? 0,
        height: size?.height ?? 0,
        size: stats.size,
        position
      })
    }
  }

  return rows
}

/**
 * Runs a workflow on one ComfyUI to its end, reporting its progress as the job's, and turns the files it
 * wrote into asset rows (not yet saved). Image, cutout and upscale jobs run their whole job this way; an Animate job
 * cuts its frames out with it.
 *
 * @param frameSize - The size of a video the workflow saves, which no file header says; `null` for none
 * @throws {CanceledError} When the run was canceled
 * @throws {Error} When ComfyUI refuses or fails the workflow, or writes nothing
 */
export async function runComfyGraph(
  place: Engine.Place,
  jobId: string,
  built: BuiltGraph,
  control: RunControl,
  frameSize: Size | null = null
) {
  if (control.isCanceled) throw new CanceledError()
  const promptId = await queuePrompt(place, built.graph, clientId)

  // ComfyUI loses an interrupt that lands after it took the prompt off its queue but before it started
  // on it: it logs "Interrupting prompt" and then clears the flag as the run begins. That gap is right
  // after the prompt is queued, when an early cancel arrives, so the interrupt is sent again until the
  // run ends
  let retry: ReturnType<typeof setInterval> | null = null
  control.cancel = async () => {
    await cancelPrompt(place, promptId)
    retry ??= setInterval(() => void cancelPrompt(place, promptId), INTERRUPT_RETRY_MS)
  }
  if (control.isCanceled) await control.cancel()

  let label = "Starting"
  const report = (value: number, max: number) =>
    void publishEvent({ type: "progress", id: jobId, label, value, max }).catch(
      () => undefined
    )

  let history: ComfyHistory
  try {
    history = await watchPrompt(
      place,
      promptId,
      (nodeId) => {
        label = built.labels[nodeId] ?? label
        report(0, 0)
      },
      (nodeId, value, max) => {
        if (nodeId) label = built.labels[nodeId] ?? label
        report(value, max)
      },
      () => control.isCanceled
    )
  } finally {
    if (retry) clearInterval(retry)
  }
  // A cancel that came too late to interrupt still wins: the job ends canceled, and its files don't become
  // assets
  if (control.isCanceled) throw new CanceledError()

  const assets = await collectAssets(place, jobId, built.outputs, history, frameSize)
  if (assets.length === 0) throw new Error("ComfyUI finished without writing any files")
  return assets
}

/**
 * Runs one job and saves what it produced: voice jobs on the text-to-speech service, caption jobs on the
 * captioning service, chat replies on llama.cpp, spoken chat messages on both, Animate on sd-cli,
 * everything else on ComfyUI. Status changes are the caller's.
 *
 * @param job - A job already marked `running`
 * @param control - Receives the way to stop the run; a cancel that arrived earlier is honoured
 * @throws {CanceledError} When the run was canceled
 * @throws {Error} When a model is missing, the engine rejects or fails the job, or nothing was written
 */
export async function processJob(job: Job, control: RunControl) {
  if (job.params.kind === "voice") return runVoiceJob(job, job.params, control)
  if (job.params.kind === "caption") return runCaptionJob(job, job.params, control)
  if (job.params.kind === "chat") return runChatJob(job, job.params, control)
  if (job.params.kind === "speech") return runSpeechJob(job, job.params, control)
  if (job.params.kind === "video") return runVideoJob(job, job.params, control)

  const place = placeOf(job.params)
  // ComfyUI's models need the whole card, so the services' models on it give their VRAM back first
  await claimGpu(place, "comfy")

  const inputs = await db
    .select(pick(assetColumns, ["id", "root", "path", "width", "height"]))
    .from(schema.jobInputs)
    .innerJoin(schema.assets, eq(schema.assets.id, schema.jobInputs.assetId))
    .where(eq(schema.jobInputs.jobId, job.id))
    .orderBy(asc(schema.jobInputs.position))
  // ComfyUI on a pod reads them from its own folders, at the same relative paths
  await Promise.all(inputs.map((input) => sendEngineFile(place, input)))
  const references = inputs.map((input) => ({ imageName: comfyImageName(input) }))
  const models = await currentModels(place)

  let built: BuiltGraph
  switch (job.params.kind) {
    case "image":
      built = buildImageGraph({
        jobId: job.id,
        prompt: job.prompt,
        params: job.params,
        references,
        models
      })
      break
    case "cutout": {
      const [reference] = references
      if (!reference) throw new Error("A cutout job needs an image")

      built = buildCutoutGraph({ jobId: job.id, reference, models })
      break
    }
    case "upscale": {
      const [reference] = references
      if (!reference) throw new Error("An upscale job needs an image")

      built = buildUpscaleGraph({ jobId: job.id, reference, params: job.params, models })
      break
    }
  }

  const assets = await runComfyGraph(place, job.id, built, control)
  await db.insert(schema.assets).values(assets)
}
