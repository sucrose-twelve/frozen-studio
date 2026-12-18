import { and, asc, eq } from "drizzle-orm"

import { REDIS_KEYS } from "@/constants"
import { db, schema } from "@/drizzle"
import type { Job } from "@/drizzle/types"
import { gpusOf, laneOf, needsPod, placeOf } from "@/libs/lane"
import { logger } from "@/libs/logger"
import { publishEvent } from "@/libs/queue"
import { redis, redisDedicated } from "@/libs/redis"

import { freeComfyVram, setComfyAutoFree } from "./comfy-memory"
import { CanceledError, connectComfySockets } from "./comfy-socket"
import {
  isAnotherWorkerRunning,
  refreshGpuSoon,
  setRunningJob,
  startEngineMonitor,
  waitForComfy
} from "./engine"
import { isPodMode } from "./pod"
import { isPodManaged, resumePod, startPod, stopPod } from "./pod-control"
import { processJob, runsOnComfy, type RunControl } from "./process"
import { stopServices } from "./service"

const STOPPED_MESSAGE = "Interrupted: the worker stopped while this job was running"

/**
 * The job each lane is running. The lanes run side by side: this PC's and, with a pod set up, the pod's.
 */
const current: Record<Engine.Place, RunControl | null> = { local: null, pod: null }

/**
 * One lock per GPU, held by the job that uses it for its whole run. A lane only ever needs its own,
 * except a chat message's speech, which uses both (`gpusOf`): the lock keeps it from sharing this PC's
 * card with a job of the other lane.
 */
const gpuLocks: Record<Engine.Place, Promise<void>> = {
  local: Promise.resolve(),
  pod: Promise.resolve()
}

/**
 * Waits for a GPU and takes it.
 *
 * @returns Gives it back
 */
async function lockGpu(place: Engine.Place) {
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  const before = gpuLocks[place]
  gpuLocks[place] = before.then(() => held)
  await before
  return release
}

async function readJob(jobId: string) {
  const [job] = await db
    .select()
    .from(schema.jobs)
    .where(eq(schema.jobs.id, jobId))
    .limit(1)

  return job ?? null
}

async function finishJob(jobId: string, status: Media.JobStatus, error: string | null) {
  await db
    .update(schema.jobs)
    .set({ status, error, finishedAt: new Date() })
    .where(eq(schema.jobs.id, jobId))
  await publishEvent({ type: "job", id: jobId, status, ...(error ? { error } : {}) })
}

/**
 * Puts the queues back in step with the database after a restart.
 *
 * - A job still marked `running` belonged to a worker that is gone: it failed.
 * - A `queued` job missing from its lane's list (Redis was flushed, the push never happened, or it waited
 *   in the single list from before there were lanes) is pushed again, oldest first.
 */
async function recover() {
  const interrupted = await db
    .update(schema.jobs)
    .set({ status: "failed", error: STOPPED_MESSAGE, finishedAt: new Date() })
    .where(eq(schema.jobs.status, "running"))
    .returning({ id: schema.jobs.id })

  const queued = await db
    .select({ id: schema.jobs.id, params: schema.jobs.params })
    .from(schema.jobs)
    .where(eq(schema.jobs.status, "queued"))
    .orderBy(asc(schema.jobs.createdAt))

  const client = await redis()
  await client.del(REDIS_KEYS.legacyQueue)
  let missing = 0
  for (const lane of ["local", "pod"] as const) {
    const queue = REDIS_KEYS.queues[lane]
    const listed = new Set(await client.lRange(queue, 0, -1))
    const ids = queued
      .filter((job) => laneOf(job.params) === lane && !listed.has(job.id))
      .map((job) => job.id)
    if (ids.length > 0) await client.lPush(queue, ids)
    missing += ids.length
  }

  if (interrupted.length > 0 || missing > 0) {
    logger(`Recovered: ${interrupted.length} interrupted, ${missing} re-queued`)
  }
}

/**
 * Runs one job to its end, whatever that end is, with the GPUs it uses held (`gpusOf`).
 */
async function run(lane: Engine.Place, job: Job) {
  const jobId = job.id
  const startedAt = new Date()
  const control: RunControl = { jobId, cancel: null, isCanceled: false }
  current[lane] = control

  // Only from `queued`, as `cancelJob` only cancels from it: whichever comes first wins. A cancel after
  // this finds the run in `current`
  const [started] = await db
    .update(schema.jobs)
    .set({ status: "running", startedAt, error: null })
    .where(and(eq(schema.jobs.id, jobId), eq(schema.jobs.status, "queued")))
    .returning({ id: schema.jobs.id })
  if (!started) {
    current[lane] = null
    return
  }
  await publishEvent({ type: "job", id: jobId, status: "running" })
  await setRunningJob(lane, jobId)

  const name = `${job.kind} job ${jobId.slice(0, 8)}`
  try {
    await processJob(job, control)
    await finishJob(jobId, "succeeded", null)
    logger(`Finished ${name}`, startedAt)
  } catch (error) {
    if (error instanceof CanceledError || control.isCanceled) {
      await finishJob(jobId, "canceled", null)
      logger(`Canceled ${name}`, startedAt)
    } else {
      const message = error instanceof Error ? error.message : String(error)
      await finishJob(jobId, "failed", message)
      logger(`Failed ${name}: ${message}`, startedAt)
    }
  } finally {
    current[lane] = null
    await setRunningJob(lane, null)
  }
}

/**
 * Takes one job from a lane's queue and runs it.
 *
 * A job that is no longer `queued` was canceled or deleted while it waited and is skipped. A pod job
 * starts the pod first. If its ComfyUI isn't up yet the job keeps waiting as `queued`, so it can still be
 * canceled the cheap way. Then it takes the GPUs it uses, waiting while a job of the other lane holds one.
 */
async function runJob(lane: Engine.Place, jobId: string) {
  let job = await readJob(jobId)
  if (job?.status !== "queued") return

  const report = (label: string) =>
    void publishEvent({ type: "progress", id: jobId, label, value: 0, max: 0 })

  if (isPodManaged && needsPod(job.params)) {
    report("Starting the GPU pod (a few minutes)")
    try {
      await startPod()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await finishJob(jobId, "failed", `The GPU pod didn't start: ${message}`)
      return
    }

    job = await readJob(jobId)
    if (job?.status !== "queued") return
  }

  if (runsOnComfy(job.params)) {
    const place = placeOf(job.params)
    await waitForComfy(place, () =>
      report(
        place === "pod"
          ? "Waiting for the pod's ComfyUI to start"
          : "Waiting for ComfyUI to start"
      )
    )

    job = await readJob(jobId)
    if (job?.status !== "queued") return
  }

  const releases: (() => void)[] = []
  try {
    for (const gpu of gpusOf(job.params)) {
      // Only a job of the other lane can hold it, and only while a chat message is spoken
      if (gpu !== lane) report("Waiting for this PC's GPU")
      releases.push(await lockGpu(gpu))
    }

    job = await readJob(jobId)
    if (job?.status === "queued") await run(lane, job)
  } finally {
    for (const release of releases) release()
  }
}

async function handleControl(message: string) {
  const control = JSON.parse(message) as Engine.Control

  if (control.type === "comfy-free") {
    await freeComfyVram("asked from the memory popover")
    refreshGpuSoon()
    return
  }
  if (control.type === "comfy-auto-free") {
    await setComfyAutoFree(control.isOn)
    return
  }

  if (control.type === "pod") {
    if (!isPodManaged) return
    // A start that fails says why in the pod's status; there is no job to fail
    if (control.action === "start") await startPod().catch(() => undefined)
    else await stopPod()
    return
  }

  const running = Object.values(current).find((run) => run?.jobId === control.id)
  if (!running) return
  running.isCanceled = true
  await running.cancel?.()
}

/**
 * Takes a lane's jobs off its queue one at a time and runs them, until the worker stops. BRPOP holds its
 * connection for the whole wait, so each lane gets a connection of its own.
 */
async function runLane(lane: Engine.Place, isStopping: () => boolean) {
  const client = await redisDedicated()
  while (!isStopping()) {
    const popped = await client.brPop(REDIS_KEYS.queues[lane], 5).catch(() => null)
    if (!popped) continue

    await runJob(lane, popped.element).catch((error: Error) =>
      logger(`Lane ${lane}: ${error.message}`)
    )
  }
}

/**
 * The worker: takes jobs off the Redis queues and runs them on their engines, one at a time per GPU: one
 * lane for this PC and, with a pod set up, one for the pod, side by side. Meanwhile it reports its status
 * and listens for cancel requests. Runs until the process is stopped.
 */
export async function startWorker() {
  logger("Worker starting")
  if (await isAnotherWorkerRunning()) {
    logger("Another worker is already running. Stop it before starting this one")
    process.exit(1)
  }

  await recover()

  connectComfySockets()
  const stopMonitor = startEngineMonitor()
  // In the background: jobs wait for it through startPod if it is still connecting. A pod is rented
  // only by the header's switch or a job that needs one
  void resumePod().catch((error: Error) => logger(`Pod: ${error.message}`))

  const controlClient = await redisDedicated()
  await controlClient.subscribe(REDIS_KEYS.control, (message) => {
    handleControl(message).catch((error: Error) => logger(`Control: ${error.message}`))
  })

  let isStopping = false

  const stop = async () => {
    if (isStopping) return
    isStopping = true
    logger("Worker stopping")
    stopMonitor()

    await Promise.all(
      Object.values(current).map(async (running) => {
        if (!running) return
        await running.cancel?.().catch(() => undefined)
        await finishJob(running.jobId, "failed", STOPPED_MESSAGE).catch(() => undefined)
      })
    )
    await stopServices()
    // Nobody would be left to let the pod go once it is idle, and it bills by the second
    if (isPodManaged) await stopPod().catch(() => undefined)

    const client = await redis()
    await client.del(REDIS_KEYS.engine).catch(() => undefined)
    process.exit(0)
  }
  process.on("SIGINT", stop)
  process.on("SIGTERM", stop)

  logger("Worker ready, waiting for jobs")
  const lanes: Engine.Place[] = isPodMode ? ["local", "pod"] : ["local"]
  await Promise.all(lanes.map((lane) => runLane(lane, () => isStopping)))
}
