import fs from "node:fs"
import path from "node:path"

import { POD_PORT_OFFSET } from "@/constants"
import { POD } from "@/constants/env"
import { assetFilePath } from "@/libs/media"

/**
 * The engines whose processes the pod's agent runs, by the name its `/services/<name>` routes take.
 */
export type PodServiceName = "voice" | "caption" | "chat"

/**
 * A model folder on the pod and the names directly inside it, which is all a service's `isModel` check reads.
 */
export type ModelFolder = {
  name: string
  files: string[]
}

/**
 * What the pod has installed for the services, as its agent lists it. A service that isn't installed there
 * has an empty list.
 */
export type PodModels = {
  voice: ModelFolder[]
  caption: ModelFolder[]
  chat: string[]
  /**
   * The files in `models/video`, for sd-cli; empty while sd-cli isn't on the pod. Older agents leave it out.
   */
  video?: string[]
}

type PodHealth = {
  roots: Record<Media.AssetRoot, string>
  memory: Engine.Memory
  /**
   * Whether a setup script is running there (a build, a download). Older agents leave it out.
   */
  isSettingUp?: boolean
  /**
   * How far each model is copied to the pod's disk. Older agents leave it out.
   */
  staging?: Engine.PodModelCopy[]
}

/**
 * Whether a GPU pod is set up (`POD_URL`). Without one every engine runs on this PC.
 */
export const isPodMode = POD.url !== undefined

/**
 * The port on this PC where the tunnel brings an engine of the pod that listens on `port` there.
 */
export function podTunnelPort(port: number) {
  return port + POD_PORT_OFFSET
}

/**
 * The agent answers in a moment, though `nvidia-smi` slows it while the pod copies models. One that takes
 * longer than this is as good as down, and a status check must not hold up the worker's heartbeat behind
 * the tunnel.
 */
const HEALTH_TIMEOUT_MS = 5_000

/**
 * How long after a file has crossed the tunnel the status checks still count as held up by it. A check
 * sent while the file was crossing can fail up to `HEALTH_TIMEOUT_MS` after it is done; without this the
 * pod read offline for a few seconds after every upload or download (seen 2026-12-16).
 */
const TRANSFER_GRACE_MS = HEALTH_TIMEOUT_MS + 1_000

/**
 * The least time a media file gets to cross the tunnel, either way.
 */
const FILE_TIMEOUT_MS = 60_000

/**
 * The slowest upload a file is given time for, in bytes per millisecond (16 KB/s). One TCP connection from
 * this PC to a pod across the world has moved as little as 40 KB/s up (the route loses packets; downloads
 * run 30 times faster), so a 3 MB image takes over a minute.
 */
const SLOWEST_UPLOAD_BYTES_PER_MS = 16

/**
 * A finished video and its frames come down far faster than anything goes up, but can be tens of MB.
 */
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000

/**
 * Stopping a service there kills its process and waits for it to go, which frees its VRAM.
 */
const SERVICE_TIMEOUT_MS = 30_000

let health: PodHealth | null = null
/**
 * The pod's media folders, kept from the last answer: they don't change while a pod lives, and a health
 * check that is slow for a moment (the pod busy copying models) must not fail the job that asks for them.
 */
let roots: PodHealth["roots"] | null = null
let models: PodModels | null = null
/**
 * How many media files are crossing the tunnel right now. A file fills the tunnel's one connection, so
 * the status checks behind it time out while the pod is fine.
 */
let transfers = 0
/**
 * When the last of them was done, for `TRANSFER_GRACE_MS`.
 */
let transferEndedAt = 0

function podUrl(pathname: string) {
  if (!POD.url) throw new Error("No pod is set up (POD_URL)")
  return new URL(pathname, POD.url).toString()
}

async function readAnswer(response: Response) {
  const answer = (await response.json().catch(() => null)) as { message?: string } | null
  return answer?.message ?? `The pod answered ${response.status}`
}

/**
 * The route of a media file on the agent: its root, then its path, each part escaped.
 */
function fileRoute(root: Media.AssetRoot, relativePath: string) {
  return `/files/${root}/${relativePath.split("/").map(encodeURIComponent).join("/")}`
}

/**
 * Runs a file transfer, counted so the status checks know the tunnel is busy (`isPodTransferring`).
 */
async function transfer<T>(run: () => Promise<T>) {
  transfers += 1
  try {
    return await run()
  } finally {
    transfers -= 1
    transferEndedAt = Date.now()
  }
}

/**
 * Whether a media file is crossing the tunnel, or did a moment ago (`TRANSFER_GRACE_MS`). A status check
 * that times out meanwhile says nothing about the pod, so the last answer stands.
 */
export function isPodTransferring() {
  return transfers > 0 || Date.now() - transferEndedAt < TRANSFER_GRACE_MS
}

/**
 * Asks the pod's agent how it is, keeping its folders and memory for the calls below. Called on every
 * status beat. While a file is crossing the tunnel, a check that fails keeps the last answer.
 *
 * @returns Whether the agent answered
 */
export async function checkPod() {
  try {
    const response = await fetch(podUrl("/health"), {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS)
    })
    health = response.ok ? ((await response.json()) as PodHealth) : null
    if (health) roots = health.roots
  } catch {
    if (!isPodTransferring()) health = null
  }
  return health !== null
}

/**
 * Reads again which models the pod has. Called on the slower beat that refreshes ComfyUI's models.
 */
export async function refreshPodModels() {
  try {
    const response = await fetch(podUrl("/models"), {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS)
    })
    if (response.ok) models = (await response.json()) as PodModels
  } catch {
    // Kept as they were: a pod that doesn't answer for a moment still has its models
  }
}

/**
 * The pod's models as last read, or `null` before the agent first answered.
 */
export function podModels() {
  return models
}

/**
 * Puts back the models a pod had before, while none is on to ask.
 */
export function restorePodModels(saved: PodModels) {
  models ??= saved
}

/**
 * Whether the pod is being set up by hand (a build or a download from `<volume>/frozen/setup/`), which keeps
 * it from going idle.
 */
export function isPodSettingUp() {
  return health?.isSettingUp ?? false
}

/**
 * How far each model is copied to the pod's disk, as of the last check; empty while it doesn't answer.
 */
export function podStaging() {
  return health?.staging ?? []
}

/**
 * The pod's RAM and VRAM as of the last check, or `null` while it doesn't answer.
 */
export function podMemory() {
  return health?.memory ?? null
}

/**
 * Where an engine finds a media file: the path on the pod for one there, the one on this disk otherwise.
 *
 * @throws {Error} When the path would leave its root, or the pod hasn't answered yet
 */
export function engineFilePath(
  place: Engine.Place,
  root: Media.AssetRoot,
  relativePath: string
) {
  if (place === "local") {
    const local = assetFilePath({ root, path: relativePath })
    if (!local) throw new Error(`A media path leaves its folder: ${relativePath}`)
    return local
  }
  if (!roots) throw new Error("The pod hasn't answered yet")

  return `${roots[root]}/${relativePath}`
}

/**
 * Whether the pod already has a file of this size at that route: an image it made itself and sent down,
 * or one sent up for an earlier job. A pod with an agent too old to answer `HEAD` has none.
 */
async function isOnPod(route: string, size: number) {
  try {
    const response = await fetch(podUrl(route), {
      method: "HEAD",
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS)
    })
    return response.ok && Number(response.headers.get("content-length")) === size
  } catch {
    return false
  }
}

/**
 * Gives an engine on the pod a media file it will read: a reference image, a voice sample. Does nothing
 * for an engine here, which reads it from disk, or when the pod already has it.
 *
 * @returns Where the engine finds it (`engineFilePath`)
 * @throws {Error} When the file is missing here or the pod refuses it
 */
export async function sendEngineFile(
  place: Engine.Place,
  asset: { root: Media.AssetRoot; path: string }
) {
  if (place === "pod") {
    const local = assetFilePath(asset)
    if (!local) throw new Error(`A media path leaves its folder: ${asset.path}`)

    const route = fileRoute(asset.root, asset.path)
    const data = await fs.promises.readFile(local)

    if (!(await isOnPod(route, data.length))) {
      const timeoutMs = FILE_TIMEOUT_MS + data.length / SLOWEST_UPLOAD_BYTES_PER_MS
      const response = await transfer(() =>
        fetch(podUrl(route), {
          method: "PUT",
          body: data,
          signal: AbortSignal.timeout(timeoutMs)
        })
      )
      if (!response.ok) throw new Error(await readAnswer(response))
    }
  }

  return engineFilePath(place, asset.root, asset.path)
}

/**
 * Brings a file an engine on the pod wrote into the output directory here, at the same relative path, so
 * the app serves it like any other. Does nothing for an engine here, which wrote it there itself.
 *
 * @throws {Error} When the pod doesn't have it
 */
export async function fetchEngineFile(place: Engine.Place, relativePath: string) {
  if (place === "local") return

  const local = assetFilePath({ root: "output", path: relativePath })
  if (!local) throw new Error(`A media path leaves its folder: ${relativePath}`)

  const data = await transfer(async () => {
    const response = await fetch(podUrl(fileRoute("output", relativePath)), {
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)
    })
    if (!response.ok) throw new Error(await readAnswer(response))
    return Buffer.from(await response.arrayBuffer())
  })

  await fs.promises.mkdir(path.dirname(local), { recursive: true })
  await fs.promises.writeFile(local, data)
}

/**
 * Has the pod's agent start a service, or restart it with other options (another chat model). One already
 * running with the same options is left as it is.
 *
 * @param options - What the agent needs for this start: always the `port` it listens on (the tunnel's), and
 *   `{ device }` for voice, `{ model, context }` for chat
 * @throws {Error} When the agent refuses, e.g. the model isn't on the pod
 */
export async function startPodService(
  name: PodServiceName,
  options: Record<string, unknown> = {}
) {
  const response = await fetch(podUrl(`/services/${name}/start`), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(options),
    signal: AbortSignal.timeout(SERVICE_TIMEOUT_MS)
  })
  if (!response.ok) throw new Error(await readAnswer(response))
}

/**
 * Has the pod's agent stop a service, which frees its VRAM. A pod that doesn't answer has nothing to stop.
 */
export async function stopPodService(name: PodServiceName) {
  await fetch(podUrl(`/services/${name}/stop`), {
    method: "POST",
    signal: AbortSignal.timeout(SERVICE_TIMEOUT_MS)
  }).catch(() => undefined)
}

/**
 * What the agent needs to run one Animate job on sd-cli. Model names are bare file names in the pod's
 * `models/video`; the start image is a media file already sent there, as `<root>/<path>`.
 */
export type PodVideoRequest = {
  job: string
  prompt: string
  model: string
  textEncoder: string
  vae: string
  audioVae: string | null
  width: number
  height: number
  frames: number
  fps: number
  steps: number
  seed: number
  startImage: string | null
  saveFrames: boolean
}

/**
 * How the pod's sd-cli run is doing. `files` (relative to the output folder: the video first, then its
 * frames) are there once it ended well.
 */
export type PodVideoStatus = {
  running: boolean
  exitCode: number | null
  progress: Engine.Progress
  files: string[]
  log: string[]
}

/**
 * Has the pod's agent start an Animate job on sd-cli. One runs at a time.
 *
 * @throws {Error} When the agent refuses, e.g. a model isn't on the pod
 */
export async function startPodVideo(request: PodVideoRequest) {
  const response = await fetch(podUrl("/video/start"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(SERVICE_TIMEOUT_MS)
  })
  if (!response.ok) throw new Error(await readAnswer(response))
}

/**
 * How the pod's Animate job is doing, or `null` when the agent doesn't answer for a moment.
 */
export async function readPodVideo() {
  try {
    const response = await fetch(podUrl("/video"), {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS)
    })
    return response.ok ? ((await response.json()) as PodVideoStatus) : null
  } catch {
    return null
  }
}

/**
 * Stops the pod's Animate job at once. A pod that doesn't answer has nothing to stop.
 */
export async function stopPodVideo() {
  await fetch(podUrl("/video/stop"), {
    method: "POST",
    signal: AbortSignal.timeout(SERVICE_TIMEOUT_MS)
  }).catch(() => undefined)
}

/**
 * Whether the pod's agent is still copying a service's models to the pod's disk before it starts it: the
 * chat and caption models are copied the first time a job needs them, which takes a minute or two. A start
 * waits for that, and its own time limit counts from when the copy ends.
 */
export async function isPodServiceCopying(name: PodServiceName) {
  try {
    const response = await fetch(podUrl(`/services/${name}`), {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS)
    })
    const answer = (await response.json()) as { copying?: boolean }
    return answer.copying === true
  } catch {
    return false
  }
}

/**
 * The last lines a service on the pod printed, to explain a start that failed.
 */
export async function readPodServiceLog(name: PodServiceName) {
  try {
    const response = await fetch(podUrl(`/services/${name}`), {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS)
    })
    const answer = (await response.json()) as { log?: string[] }
    return answer.log ?? []
  } catch {
    return []
  }
}

/**
 * The pod as the header lists it.
 */
export function describePod(): Engine.Service {
  return {
    name: "Pod",
    state: health ? "online" : "offline",
    address: POD.url ? new URL(POD.url).host : ""
  }
}
