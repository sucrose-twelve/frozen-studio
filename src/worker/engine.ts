import { sql } from "drizzle-orm"

import { ENGINE_HEARTBEAT_MS, REDIS_KEYS } from "@/constants"
import { COMFY, DB, REDIS } from "@/constants/env"
import { db } from "@/drizzle"
import { comfyUrl, isComfyOnline } from "@/libs/comfy/client"
import { discoverModels, type ComfyModels } from "@/libs/comfy/discover"
import { logger } from "@/libs/logger"
import { readEngineStatus, writeEngineStatus } from "@/libs/queue"
import { redis } from "@/libs/redis"

import { findCaptionModels } from "./caption"
import { markComfyUsed, tendComfyMemory } from "./comfy-memory"
import { readGpuProcesses, vramUsersOf, type GpuProcess } from "./gpu"
import { findChatModels } from "./llama"
import { readMemory } from "./memory"
import {
  checkPod,
  describePod,
  isPodMode,
  isPodSettingUp,
  isPodTransferring,
  podMemory,
  podModels,
  podStaging,
  refreshPodModels,
  restorePodModels,
  type PodModels
} from "./pod"
import { describePodControl, isPodManaged, setPodListener, tendPod } from "./pod-control"
import { describeServices } from "./service"
import { findVoiceModels } from "./voice"

/**
 * How long Postgres gets to answer the status check. A database that is down can leave a connection
 * attempt hanging for far longer, which would hold up every beat behind it.
 */
const DATABASE_CHECK_MS = 1_500

const NO_COMFY_MODELS: ComfyModels = { image: null, cutout: null, upscale: null }

/**
 * Model files change rarely (a download, a delete), and the VRAM counter costs a PowerShell start: both are
 * refreshed on a slower beat than the status itself.
 */
const MODELS_REFRESH_MS = 30_000

/**
 * How many status checks in a row the pod's ComfyUI may miss before it counts as offline. It stops
 * answering for a few seconds while it moves a large model in or out of VRAM: a Qwen-Image edit loads a
 * 17 GB text encoder, a 14 GB model and 17 GB per reference image of cache, and missed the 2.5-second check
 * for 2 to 9 seconds each time (seen 2026-12-12). Three misses, about 12 seconds, outlast that, and a pod
 * that is really gone is reported off by its own control anyway.
 */
const POD_COMFY_MISSES = 3
const VRAM_REFRESH_MS = 20_000

/**
 * One ComfyUI as the last beats saw it: this PC's, or the pod's through the tunnel.
 */
type ComfyState = {
  isOnline: boolean
  models: ComfyModels
  modelsAt: number
  /**
   * The checks it has missed in a row.
   */
  misses: number
}

type EngineState = {
  comfy: Record<Engine.Place, ComfyState>
  isPodOnline: boolean
  podModelsAt: number
  hasRestoredModels: boolean
  vramUsers: Engine.VramUser[]
  /**
   * The GPU counter's last read: other programs' VRAM, and ComfyUI's own.
   */
  gpuProcesses: GpuProcess[] | null
  /**
   * The job each lane is running. One in the pod's lane keeps the pod from going idle.
   */
  running: Record<Engine.Place, string | null>
  vramAt: number
}

const state: EngineState = {
  comfy: {
    local: { isOnline: false, models: NO_COMFY_MODELS, modelsAt: 0, misses: 0 },
    pod: { isOnline: false, models: NO_COMFY_MODELS, modelsAt: 0, misses: 0 }
  },
  isPodOnline: false,
  podModelsAt: 0,
  hasRestoredModels: false,
  vramUsers: [],
  gpuProcesses: null,
  running: { local: null, pod: null },
  vramAt: 0
}

/**
 * Whether another worker is alive, judged by its status in Redis still getting newer. Two workers would run
 * two jobs on the one GPU at once, and the second would fail the first one's job as "interrupted" on its
 * way up, so a second worker must not start.
 *
 * A status left behind by a worker that was killed stops changing; waiting two heartbeats tells the two
 * apart. With no status at all (the usual case) this returns at once.
 */
export async function isAnotherWorkerRunning() {
  const before = await readEngineStatus()
  if (!before) return false

  await new Promise((resolve) => setTimeout(resolve, ENGINE_HEARTBEAT_MS * 2))
  const after = await readEngineStatus()

  return !!after && after.updatedAt > before.updatedAt
}

/**
 * Everything that can run on one side right now.
 *
 * - This PC: what its ComfyUI has, and the voice and caption engines installed beside this project.
 *   Animate and Chat have none here: they run on the pod only
 * - The pod: what its ComfyUI has, its caption and chat models, and Animate's on sd-cli (`findVideoModels`).
 *   Voice runs on this PC only
 */
function allModels(place: Engine.Place): Engine.Models {
  const comfy = state.comfy[place].models
  const caption = findCaptionModels(place)

  if (place === "pod") {
    const chat = findChatModels()
    return {
      ...comfy,
      video: findVideoModels(podModels()?.video ?? []),
      voice: null,
      caption: caption.length > 0 ? { models: caption } : null,
      chat: chat.length > 0 ? { models: chat } : null
    }
  }

  const voice = findVoiceModels()
  return {
    ...comfy,
    video: null,
    voice: voice.length > 0 ? { models: voice } : null,
    caption: caption.length > 0 ? { models: caption } : null,
    chat: null
  }
}

/**
 * Animate's models among the files in the pod's `models/video`, by name: Sakura's MiniMax-H3 builds for
 * sd-cli. The denoisers are the GGUFs that aren't the text encoder; the VAEs are named for video and audio.
 * `null` until there is at least a denoiser, the text encoder and the video VAE.
 */
function findVideoModels(files: string[]): Engine.VideoModels | null {
  const isTextEncoder = (name: string) => /text.?encoder/i.test(name)
  const models = files.filter((name) => /\.gguf$/i.test(name) && !isTextEncoder(name))
  const textEncoder = files.find((name) => /\.gguf$/i.test(name) && isTextEncoder(name))
  const vae = files.find((name) => /video.?vae/i.test(name))
  if (models.length === 0 || !textEncoder || !vae) return null

  return {
    models,
    textEncoder,
    vae,
    audioVae: files.find((name) => /audio.?vae/i.test(name)) ?? null
  }
}

async function isDatabaseOnline() {
  const timeout = new Promise<false>((resolve) =>
    setTimeout(() => resolve(false), DATABASE_CHECK_MS)
  )
  const check = db
    .execute(sql`select 1`)
    .then(() => true)
    .catch(() => false)

  return Promise.race([check, timeout])
}

/**
 * The programs the header lists, as of this beat. Redis is online by definition: this status only reaches
 * a browser through it.
 */
async function describeAll(): Promise<Engine.Service[]> {
  const [isDatabaseUp, engineServices] = await Promise.all([
    isDatabaseOnline(),
    describeServices()
  ])

  return [
    {
      name: "ComfyUI",
      state: state.comfy.local.isOnline ? "online" : "offline",
      address: new URL(COMFY.url).host
    },
    ...(isPodMode
      ? [
          {
            name: "ComfyUI · Pod",
            state: state.comfy.pod.isOnline ? ("online" as const) : ("offline" as const),
            address: new URL(comfyUrl("pod")).host
          }
        ]
      : []),
    {
      name: "Postgres",
      state: isDatabaseUp ? "online" : "offline",
      address: `${DB.host}:${DB.port}`
    },
    { name: "Redis", state: "online", address: `${REDIS.host}:${REDIS.port}` },
    ...(isPodMode ? [describePod()] : []),
    ...engineServices
  ]
}

/**
 * Checks one ComfyUI, and reads its models again when it has just come up or they are due.
 */
async function checkComfy(place: Engine.Place, now: number) {
  const comfy = state.comfy[place]
  const wasOnline = comfy.isOnline
  const isUp = await isComfyOnline(place)
  // A check held up behind a file crossing the tunnel isn't a miss: otherwise a long upload uses up
  // `POD_COMFY_MISSES` and the pod's ComfyUI reads offline the moment it is done
  const isHeldUp = place === "pod" && isPodTransferring()
  comfy.misses = isUp ? 0 : isHeldUp ? comfy.misses : comfy.misses + 1

  // The pod's ComfyUI keeps its last answer while it may only be busy: loading a large model
  // (`POD_COMFY_MISSES`), or behind a file crossing the tunnel, which holds up the check. Not once the pod
  // is being let go, or is gone
  const isPodUp = !isPodManaged || describePodControl(false)?.state === "on"
  const isBusyOnPod =
    place === "pod" &&
    wasOnline &&
    isPodUp &&
    (comfy.misses < POD_COMFY_MISSES || isPodTransferring())
  comfy.isOnline = isUp || isBusyOnPod

  const name = place === "pod" ? "The pod's ComfyUI" : "ComfyUI"
  if (!comfy.isOnline) {
    // A pod the worker rents is off between sessions, and a job queued then starts it: the forms keep
    // offering what it had
    if (place === "local" || !isPodManaged) comfy.models = NO_COMFY_MODELS
    comfy.modelsAt = 0
  } else if (!wasOnline || now - comfy.modelsAt > MODELS_REFRESH_MS) {
    comfy.models = await discoverModels(place).catch(() => comfy.models)
    comfy.modelsAt = now
    if (!wasOnline) logger(`${name} is online`)
  }
  if (wasOnline && !comfy.isOnline) logger(`${name} went offline`)
}

/**
 * Checks this PC's ComfyUI and the pod's engines, and writes the worker's status to Redis. Called on a
 * timer, and directly whenever the running job changes so the browsers hear about it at once.
 */
export async function reportEngine() {
  const now = Date.now()
  const wasPodOnline = state.isPodOnline
  const [isPodUp] = await Promise.all([
    isPodMode ? checkPod() : false,
    checkComfy("local", now),
    isPodMode ? checkComfy("pod", now) : undefined
  ])
  state.isPodOnline = isPodUp

  if (
    state.isPodOnline &&
    (!wasPodOnline || now - state.podModelsAt > MODELS_REFRESH_MS)
  ) {
    await refreshPodModels()
    state.podModelsAt = now
  }
  if (isPodMode && wasPodOnline !== state.isPodOnline) {
    logger(state.isPodOnline ? "The pod is online" : "The pod went offline")
  }
  if (isPodManaged) await rememberPodModels(state.comfy.pod.isOnline && state.isPodOnline)

  // The counter is of every program on this PC's GPU: the others, and ComfyUI for the memory popover
  if (now - state.vramAt > VRAM_REFRESH_MS) {
    state.vramAt = now
    state.gpuProcesses = await readGpuProcesses()
    state.vramUsers = vramUsersOf(state.gpuProcesses)
  }

  const [client, services, memory] = await Promise.all([
    redis(),
    describeAll(),
    readMemory()
  ])
  const [queuedHere, queuedOnPod] = await Promise.all([
    client.lLen(REDIS_KEYS.queues.local),
    client.lLen(REDIS_KEYS.queues.pod)
  ])
  // Only the pod's lane keeps it on, and setting it up: a job on this PC lets it go idle
  const isPodBusy =
    isPodMode && (state.running.pod !== null || queuedOnPod > 0 || isPodSettingUp())
  await tendPod(isPodBusy)
  const comfyMemory = await tendComfyMemory(
    state.comfy.local.isOnline,
    state.running.local !== null || queuedHere > 0,
    state.gpuProcesses
  )

  await writeEngineStatus({
    isComfyOnline: state.comfy.local.isOnline,
    models: allModels("local"),
    vramUsers: state.vramUsers,
    services,
    memory,
    comfyMemory,
    isPodMode,
    podEngine: isPodMode
      ? {
          isComfyOnline: state.comfy.pod.isOnline,
          models: allModels("pod"),
          memory: podMemory(),
          staging: podStaging()
        }
      : null,
    pod: describePodControl(isPodBusy),
    runningJobIds: Object.values(state.running).filter((id) => id !== null),
    queued: queuedHere + queuedOnPod,
    updatedAt: now
  })
}

/**
 * Keeps the models of a rented pod in Redis while it is on, and reads them back while it is off, so the
 * forms offer them across pod and worker restarts.
 *
 * @param isPodUp - Whether the pod and its ComfyUI answer, and so the models just read are current
 */
async function rememberPodModels(isPodUp: boolean) {
  const client = await redis()
  const saved = state.hasRestoredModels ? null : await client.get(REDIS_KEYS.podModels)
  state.hasRestoredModels = true

  if (isPodUp) {
    const pod = podModels()
    if (pod) {
      await client.set(
        REDIS_KEYS.podModels,
        JSON.stringify({ comfy: state.comfy.pod.models, pod })
      )
    }
  } else if (saved) {
    const parsed = JSON.parse(saved) as { comfy: Partial<ComfyModels>; pod: PodModels }
    if (state.comfy.pod.models === NO_COMFY_MODELS) {
      state.comfy.pod.models = { ...NO_COMFY_MODELS, ...parsed.comfy }
    }
    restorePodModels(parsed.pod)
  }
}

/**
 * Starts the status heartbeat. A failed beat (Redis or ComfyUI hiccup) is logged and the next one tries
 * again.
 *
 * @returns Stops the heartbeat
 */
export function startEngineMonitor() {
  setPodListener(() => void reportEngine().catch(() => undefined))
  let isReporting = false
  const beat = async () => {
    if (isReporting) return
    isReporting = true
    try {
      await reportEngine()
    } catch (error) {
      logger(`Engine status failed: ${error instanceof Error ? error.message : error}`)
    } finally {
      isReporting = false
    }
  }

  void beat()
  const timer = setInterval(beat, ENGINE_HEARTBEAT_MS)
  return () => clearInterval(timer)
}

/**
 * @param lane - The lane that started or finished a job
 */
export function setRunningJob(lane: Engine.Place, id: string | null) {
  state.running[lane] = id
  if (lane === "local") markComfyUsed()
  return reportEngine().catch(() => undefined)
}

/**
 * The models found on one side on the last check, looked up now if its ComfyUI hasn't been reached yet.
 */
export async function currentModels(place: Engine.Place) {
  if (state.comfy[place].modelsAt === 0) await reportEngine()
  return allModels(place)
}

/**
 * Resolves once a ComfyUI answers, checking every few seconds.
 *
 * @param place - This PC's ComfyUI, or the pod's
 * @param onWaiting - Called before each wait, to tell the user why nothing is happening
 */
export async function waitForComfy(place: Engine.Place, onWaiting: () => void) {
  while (!(await isComfyOnline(place))) {
    onWaiting()
    await new Promise((resolve) => setTimeout(resolve, 3_000))
  }
}

/**
 * Reads the GPU counter again on the next beat instead of up to `VRAM_REFRESH_MS` later, e.g. once
 * ComfyUI has let go of its models.
 */
export function refreshGpuSoon() {
  state.vramAt = 0
}
