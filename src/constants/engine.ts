/**
 * Redis names shared by the app and the worker. Everything is prefixed, since the Redis server is shared
 * with other projects.
 */
export const REDIS_KEYS = {
  // Lists of job ids waiting for the worker, one per lane (`laneOf`): LPUSH by the app, RPUSH for a chat
  // reply, BRPOP by the lane
  queues: { local: "frozen:queue:local", pod: "frozen:queue:pod" },
  // The single list from before there were lanes; the worker empties it on start
  legacyQueue: "frozen:queue",
  // JSON `Engine.Status`, rewritten by the worker with a short TTL
  engine: "frozen:engine",
  // Pub/sub channel of `Engine.Event`, relayed to browsers by `/api/events`
  events: "frozen:events",
  // Pub/sub channel of `Engine.Control`, from the app to the worker
  control: "frozen:control",
  // The id of the Runpod pod the worker rented, so a worker that restarts finds it again
  pod: "frozen:pod",
  // JSON of the models the pod had when last on, so the forms know them while it is off
  podModels: "frozen:pod-models",
  // "0" when ComfyUI on this PC keeps its models however long it is idle; missing or "1" lets them go
  // after `COMFY_IDLE_FREE_MS`
  comfyAutoFree: "frozen:comfy-auto-free"
} as const

/**
 * How long ComfyUI on this PC keeps its models with no job here before the worker lets them go, when that
 * is switched on in the memory popover.
 */
export const COMFY_IDLE_FREE_MS = 60 * 60_000

/**
 * How often the worker rewrites its status, and how long the key lives. The app treats a missing key as
 * "worker offline", so the TTL covers a few missed beats.
 */
export const ENGINE_HEARTBEAT_MS = 4_000
export const ENGINE_STATUS_TTL_SECONDS = 15

/**
 * Subfolder of ComfyUI's input and output directories that holds everything Frozen writes.
 */
export const MEDIA_FOLDER = "frozen"

/**
 * Other programs are reported once they hold this much VRAM, and the UI warns from `VRAM_WARNING_GB` up:
 * with that much gone, the large models no longer fit and jobs crawl.
 */
export const VRAM_USER_MIN_GB = 0.3
export const VRAM_WARNING_GB = 1

/**
 * Why Animate and Chat can't run while the engines are on this machine: their models are on the GPU pod
 * only. The forms show it over their submit button, and the actions refuse with it.
 */
export const POD_ONLY_NOTES = {
  video: "Animate runs on the GPU pod only. Set POD_URL in .env to use it.",
  chat: "Chat runs on the GPU pod only. Set POD_URL in .env to use it."
} as const

/**
 * What the forms call each place an engine can run.
 */
export const PLACE_LABELS: Record<Engine.Place, string> = {
  pod: "GPU pod",
  local: "This PC"
}

/**
 * Why a job can't run on the pod while none is set up, for the forms and the actions.
 */
export const NO_POD_NOTE = "No GPU pod is set up. Set POD_URL in .env to use it."

/**
 * How far the tunnel moves the pod's engines on this PC: the pod's ComfyUI, which listens on 8188 there,
 * answers on 18188 here, beside this PC's own ComfyUI on 8188. The pod's agent keeps its port.
 */
export const POD_PORT_OFFSET = 10_000
