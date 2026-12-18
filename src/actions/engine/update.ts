"use server"

import { requestComfyAutoFree, requestComfyFree, requestPodSwitch } from "@/libs/queue"

import { comfyAutoFreeValidator, podSwitchValidator } from "./validator.zod"

/**
 * Switches the GPU pod on or off. The worker does the renting and letting go, which takes minutes, so this
 * only asks; the header follows the pod's state from the worker's status.
 *
 * @param input - `{ action: "start" | "stop" }`
 */
export async function switchPod(input: unknown) {
  const parsed = podSwitchValidator.safeParse(input)
  if (!parsed.success) return { ok: false as const, message: "Invalid pod action" }

  await requestPodSwitch(parsed.data.action)
  return { ok: true as const }
}

/**
 * Has ComfyUI on this PC let go of the models it holds in VRAM, and nothing else on the card. The worker
 * does it, so this only asks; the memory popover follows from the worker's status.
 */
export async function freeComfyVram() {
  await requestComfyFree()
  return { ok: true as const }
}

/**
 * Switches ComfyUI on this PC letting go of its models after an idle hour on or off.
 *
 * @param input - `{ isOn: boolean }`
 */
export async function setComfyAutoFree(input: unknown) {
  const parsed = comfyAutoFreeValidator.safeParse(input)
  if (!parsed.success) return { ok: false as const, message: "Invalid setting" }

  await requestComfyAutoFree(parsed.data.isOn)
  return { ok: true as const }
}
