import { POD_PORT_OFFSET } from "@/constants"
import { COMFY } from "@/constants/env"

export type ComfyGraph = Record<
  string,
  { class_type: string; inputs: Record<string, unknown> }
>

/**
 * A file ComfyUI wrote, as its history lists it. `subfolder` is relative to the output directory.
 */
export type ComfyFile = {
  filename: string
  subfolder: string
  type: string
}

export type ComfyHistory = {
  status?: {
    status_str: string
    completed: boolean
    messages?: [string, Record<string, unknown>][]
  }
  outputs?: Record<string, Record<string, unknown>>
}

type QueueResponse = {
  prompt_id?: string
  error?: { message?: string; details?: string }
  node_errors?: Record<
    string,
    { class_type?: string; errors?: { message?: string; details?: string }[] }
  >
}

/**
 * A request ComfyUI answered with an error, e.g. a workflow it refused to queue.
 */
export class ComfyError extends Error {}

/**
 * Where a ComfyUI answers: this PC's at `COMFY_URL`, the pod's through the tunnel on the same port moved by
 * `POD_PORT_OFFSET`.
 */
export function comfyUrl(place: Engine.Place) {
  if (place === "local") return COMFY.url.replace(/\/$/, "")

  const url = new URL(COMFY.url)
  url.hostname = "127.0.0.1"
  url.port = String(Number(url.port || 80) + POD_PORT_OFFSET)
  return url.toString().replace(/\/$/, "")
}

async function request(
  place: Engine.Place,
  pathname: string,
  init?: RequestInit,
  timeoutMs = 15_000
) {
  return fetch(`${comfyUrl(place)}${pathname}`, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs)
  })
}

async function post(place: Engine.Place, pathname: string, body: unknown) {
  return request(place, pathname, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  })
}

/**
 * Turns ComfyUI's validation answer into one readable message: the summary, then each node's complaint.
 */
function describeQueueError(response: QueueResponse) {
  const lines: string[] = []
  if (response.error?.message) {
    lines.push(
      [response.error.message, response.error.details].filter(Boolean).join(": ")
    )
  }

  for (const [nodeId, node] of Object.entries(response.node_errors ?? {})) {
    for (const error of node.errors ?? []) {
      const text = [error.message, error.details].filter(Boolean).join(": ")
      lines.push(`[${node.class_type ?? nodeId}] ${text}`)
    }
  }

  return lines.join("\n") || "ComfyUI refused the workflow"
}

export async function isComfyOnline(place: Engine.Place) {
  try {
    const response = await request(place, "/system_stats", undefined, 2_500)
    return response.ok
  } catch {
    return false
  }
}

/**
 * The choices of a node's combo input, which for loader nodes is the list of installed model files.
 *
 * @param nodeClass - A ComfyUI node class, e.g. `"VAELoader"`
 * @param input - The combo input's name, e.g. `"vae_name"`
 * @returns The file names, or an empty list when the node isn't installed
 */
export async function readComboOptions(
  place: Engine.Place,
  nodeClass: string,
  input: string
) {
  const response = await request(place, `/object_info/${encodeURIComponent(nodeClass)}`)
  if (!response.ok) return []

  const info = (await response.json()) as Record<
    string,
    { input?: Record<string, Record<string, unknown[]>> }
  >
  const inputs = info[nodeClass]?.input
  const spec = inputs?.required?.[input] ?? inputs?.optional?.[input]
  if (!spec) return []

  // Older nodes list the choices first; newer ones say "COMBO" and put them in the options object
  if (Array.isArray(spec[0])) return spec[0] as string[]
  const options = (spec[1] as { options?: string[] } | undefined)?.options
  return options ?? []
}

/**
 * Queues a workflow.
 *
 * @param graph - The workflow in ComfyUI's API format
 * @param clientId - The websocket client that should receive this run's progress
 * @returns ComfyUI's prompt id
 * @throws {ComfyError} When ComfyUI rejects the workflow
 */
export async function queuePrompt(
  place: Engine.Place,
  graph: ComfyGraph,
  clientId: string
) {
  const response = await post(place, "/prompt", { prompt: graph, client_id: clientId })
  const body = (await response.json().catch(() => ({}))) as QueueResponse
  if (!response.ok || !body.prompt_id) throw new ComfyError(describeQueueError(body))

  return body.prompt_id
}

/**
 * The record of a finished run, or `null` while it is still queued or running.
 */
export async function readHistory(place: Engine.Place, promptId: string) {
  const response = await request(place, `/history/${promptId}`)
  if (!response.ok) return null

  const history = (await response.json()) as Record<string, ComfyHistory>
  return history[promptId] ?? null
}

/**
 * Whether ComfyUI still holds a prompt, waiting or running. One taken off the queue before it started is in
 * neither list, and never gets a history record either.
 */
export async function isPromptQueued(place: Engine.Place, promptId: string) {
  const response = await request(place, "/queue")
  if (!response.ok)
    throw new ComfyError(`ComfyUI answered ${response.status} for its queue`)

  // Each item is [number, prompt id, prompt, ...]
  const queue = (await response.json()) as Record<
    "queue_running" | "queue_pending",
    [number, string][] | undefined
  >
  const items = [...(queue.queue_running ?? []), ...(queue.queue_pending ?? [])]
  return items.some((item) => item[1] === promptId)
}

/**
 * Stops a run: takes it off ComfyUI's queue if it hasn't started, and interrupts it if it has.
 */
export async function cancelPrompt(place: Engine.Place, promptId: string) {
  await post(place, "/queue", { delete: [promptId] }).catch(() => null)
  await post(place, "/interrupt", { prompt_id: promptId }).catch(() => null)
}

/**
 * What ComfyUI holds, from Frozen's memory route (`comfyui/custom_nodes/frozen_memory`): its process id
 * and its models.
 *
 * @returns `null` when ComfyUI doesn't answer, or has no such route (it was started another way)
 */
export async function readComfyMemory(place: Engine.Place) {
  try {
    const response = await request(place, "/frozen/memory", undefined, 2_500)
    if (!response.ok) return null
    return (await response.json()) as { pid: number; models: Engine.ComfyModelMemory[] }
  } catch {
    return null
  }
}

/**
 * Asks ComfyUI to drop the models it holds in VRAM. It does so right away when idle, and loads them again
 * on its next run.
 */
export async function freeComfyMemory(place: Engine.Place) {
  await post(place, "/free", { unload_models: true, free_memory: true })
}

export function comfySocketUrl(place: Engine.Place, clientId: string) {
  const url = new URL(comfyUrl(place))
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
  url.pathname = "/ws"
  url.searchParams.set("clientId", clientId)

  return url.toString()
}
