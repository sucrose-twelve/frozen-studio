import fs from "node:fs"
import path from "node:path"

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
}

type PodHealth = {
  roots: Record<Media.AssetRoot, string>
  memory: Engine.Memory
}

/**
 * Whether the engines run on a pod (`POD_URL` is set) rather than on this machine.
 */
export const isPodMode = POD.url !== undefined

/**
 * The agent answers in a moment, though `nvidia-smi` slows it while the pod copies models. One that takes
 * longer than this is as good as down, and a status check must not hold up the worker's heartbeat behind
 * the tunnel.
 */
const HEALTH_TIMEOUT_MS = 5_000

/**
 * Media files are a few MB at most (an image, a voice clip); a minute is room for a slow upload.
 */
const FILE_TIMEOUT_MS = 60_000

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
 * Asks the pod's agent how it is, keeping its folders and memory for the calls below. Called on every
 * status beat.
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
    health = null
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
 * The pod's RAM and VRAM as of the last check, or `null` while it doesn't answer.
 */
export function podMemory() {
  return health?.memory ?? null
}

/**
 * Where an engine finds a media file: the path on the pod in pod mode, the one on this disk otherwise.
 *
 * @throws {Error} When the path would leave its root, or the pod hasn't answered yet
 */
export function engineFilePath(root: Media.AssetRoot, relativePath: string) {
  if (!isPodMode) {
    const local = assetFilePath({ root, path: relativePath })
    if (!local) throw new Error(`A media path leaves its folder: ${relativePath}`)
    return local
  }
  if (!roots) throw new Error("The pod hasn't answered yet")

  return `${roots[root]}/${relativePath}`
}

/**
 * Gives an engine on the pod a media file it will read: a reference image, a voice sample. Does nothing
 * when the engines run here, where they read it from disk.
 *
 * @returns Where the engine finds it (`engineFilePath`)
 * @throws {Error} When the file is missing here or the pod refuses it
 */
export async function sendEngineFile(asset: { root: Media.AssetRoot; path: string }) {
  if (isPodMode) {
    const local = assetFilePath(asset)
    if (!local) throw new Error(`A media path leaves its folder: ${asset.path}`)

    const response = await fetch(podUrl(fileRoute(asset.root, asset.path)), {
      method: "PUT",
      body: await fs.promises.readFile(local),
      signal: AbortSignal.timeout(FILE_TIMEOUT_MS)
    })
    if (!response.ok) throw new Error(await readAnswer(response))
  }

  return engineFilePath(asset.root, asset.path)
}

/**
 * Brings a file an engine on the pod wrote into the output directory here, at the same relative path, so
 * the app serves it like any other. Does nothing when the engines run here.
 *
 * @throws {Error} When the pod doesn't have it
 */
export async function fetchEngineFile(relativePath: string) {
  if (!isPodMode) return

  const local = assetFilePath({ root: "output", path: relativePath })
  if (!local) throw new Error(`A media path leaves its folder: ${relativePath}`)

  const response = await fetch(podUrl(fileRoute("output", relativePath)), {
    signal: AbortSignal.timeout(FILE_TIMEOUT_MS)
  })
  if (!response.ok) throw new Error(await readAnswer(response))

  await fs.promises.mkdir(path.dirname(local), { recursive: true })
  await fs.promises.writeFile(local, Buffer.from(await response.arrayBuffer()))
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
