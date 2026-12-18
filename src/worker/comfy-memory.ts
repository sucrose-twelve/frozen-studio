import { COMFY_IDLE_FREE_MS, REDIS_KEYS } from "@/constants"
import { freeComfyMemory, readComfyMemory } from "@/libs/comfy/client"
import { logger } from "@/libs/logger"
import { redis } from "@/libs/redis"

import type { GpuProcess } from "./gpu"

type ComfyMemoryState = {
  /**
   * When a job last started or finished on this PC, and when the models were last let go. The idle hour
   * counts from the first, and one letting go is enough until the next job.
   */
  usedAt: number
  freedAt: number
  isAutoFree: boolean
  hasReadSetting: boolean
}

const state: ComfyMemoryState = {
  usedAt: Date.now(),
  freedAt: 0,
  isAutoFree: true,
  hasReadSetting: false
}

/**
 * Notes a job starting or finishing on this PC: the idle hour starts again from now.
 */
export function markComfyUsed() {
  state.usedAt = Date.now()
}

/**
 * Has ComfyUI on this PC let go of its models. Only ComfyUI's own: the other programs on the card and
 * Frozen's voice service keep theirs.
 *
 * @param reason - Said in the log
 */
export async function freeComfyVram(reason: string) {
  await freeComfyMemory("local")
  state.freedAt = Date.now()
  logger(`Freed ComfyUI's VRAM: ${reason}`)
}

/**
 * Switches letting go after an idle hour on or off, kept in Redis across restarts.
 */
export async function setComfyAutoFree(isOn: boolean) {
  state.isAutoFree = isOn
  state.hasReadSetting = true
  const client = await redis()
  await client.set(REDIS_KEYS.comfyAutoFree, isOn ? "1" : "0")
}

async function readAutoFree() {
  if (state.hasReadSetting) return state.isAutoFree

  const client = await redis()
  state.isAutoFree = (await client.get(REDIS_KEYS.comfyAutoFree)) !== "0"
  state.hasReadSetting = true
  return state.isAutoFree
}

/**
 * What ComfyUI on this PC holds, for the status, and lets its models go once it has been idle for
 * `COMFY_IDLE_FREE_MS` (when that is on). Called on every status beat.
 *
 * @param isOnline - Whether ComfyUI on this PC answers
 * @param isBusy - Whether a job runs or waits on this PC
 * @param processes - The GPU counter's last read, `null` when it can't be read
 * @returns `null` while ComfyUI is offline
 */
export async function tendComfyMemory(
  isOnline: boolean,
  isBusy: boolean,
  processes: GpuProcess[] | null
): Promise<Engine.ComfyMemory | null> {
  if (!isOnline) return null

  const [read, isAutoFree] = await Promise.all([readComfyMemory("local"), readAutoFree()])
  const vram =
    read && processes ? (processes.find((row) => row.pid === read.pid)?.bytes ?? 0) : null
  const models = read?.models ?? null
  // Without Frozen's memory route nothing is known to be held, so nothing is let go by itself
  const isHolding = (models?.length ?? 0) > 0

  const freeAt =
    isAutoFree && isHolding && !isBusy && state.freedAt < state.usedAt
      ? state.usedAt + COMFY_IDLE_FREE_MS
      : null
  if (freeAt !== null && Date.now() >= freeAt) {
    await freeComfyVram("an hour with no job on this PC").catch((error: Error) =>
      logger(`ComfyUI: couldn't free its VRAM: ${error.message}`)
    )
  }

  return { vram, models, isAutoFree, freeAt, isBusy }
}
