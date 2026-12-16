import { POD } from "@/constants/env"

/**
 * Whether a GPU pod is set up (`POD_URL`). Server side only: it reads the environment.
 */
const isPodMode = POD.url !== undefined

/**
 * Where a job's engine runs. Without a pod everything runs on this PC. With one:
 *
 * - Animate and Chat run on the pod only, where their models are
 * - Image, Caption and Upscale run where their form said (`place`); jobs from before there was a choice
 *   run on this PC
 * - Voice, Cutout and a chat message's speech run on this PC only (the speech's translation, on
 *   the chat model, is the pod's: see `needsPod`)
 */
export function placeOf(params: Media.JobParams): Engine.Place {
  if (!isPodMode) return "local"

  switch (params.kind) {
    case "video":
    case "chat":
      return "pod"
    case "image":
    case "caption":
    case "upscale":
      return params.place ?? "local"
    default:
      return "local"
  }
}

/**
 * Where a job runs as the canvas says it while it waits or runs: `null` without a pod set up, where it could
 * only be this PC.
 */
export function briefPlace(params: Media.JobParams): Engine.Place | null {
  return isPodMode ? placeOf(params) : null
}

/**
 * Whether a job needs the GPU pod on: one that runs there, and a chat message's speech, which is translated
 * on the pod's chat model before this PC speaks it.
 */
export function needsPod(params: Media.JobParams) {
  return isPodMode && (placeOf(params) === "pod" || params.kind === "speech")
}

/**
 * Which of the worker's two queues a job waits in, and so which of its two lanes runs it: the pod's for
 * a job that needs the pod (`needsPod`), this PC's for the rest. The lanes run side by side, so a job on
 * this PC doesn't wait behind one on the pod, or behind the pod starting.
 */
export function laneOf(params: Media.JobParams): Engine.Place {
  return needsPod(params) ? "pod" : "local"
}

/**
 * The GPUs a job uses while it runs, in the order their locks are taken: its own side's, and for a chat
 * message's speech on a pod both (the pod's chat model translates, this PC's voice engine speaks). Always
 * this PC's before the pod's, so two lanes can't each hold one and wait for the other.
 */
export function gpusOf(params: Media.JobParams): Engine.Place[] {
  if (params.kind === "speech" && needsPod(params)) return ["local", "pod"]
  return [placeOf(params)]
}
