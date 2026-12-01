"use server"

import { requestPodSwitch } from "@/libs/queue"

import { podSwitchValidator } from "./validator.zod"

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
