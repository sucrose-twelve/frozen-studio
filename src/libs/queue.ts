import { ENGINE_STATUS_TTL_SECONDS, REDIS_KEYS } from "@/constants"

import { briefPlace, laneOf } from "./lane"
import { redis } from "./redis"

/**
 * Sends an event to every open browser (`/api/events` relays the channel).
 */
export async function publishEvent(event: Engine.Event) {
  const client = await redis()
  await client.publish(REDIS_KEYS.events, JSON.stringify(event))
}

/**
 * Puts jobs on the worker's queues, oldest first, each on its lane's (`laneOf`), and tells the browsers
 * they are waiting, with what each one is so a page can show it before loading it.
 *
 * @param jobs - Rows already saved with status `queued`, with their params, which pick the lane
 * @param options.isUrgent - Put them at the front, to run next: a chat reply someone is waiting for goes
 *   ahead of a batch of images
 */
export async function enqueueJobs(
  jobs: (Omit<Engine.JobBrief, "place"> & { params: Media.JobParams })[],
  { isUrgent = false }: { isUrgent?: boolean } = {}
) {
  if (jobs.length === 0) return

  const client = await redis()
  for (const lane of ["local", "pod"] as const) {
    const ids = jobs.filter((job) => laneOf(job.params) === lane).map((job) => job.id)
    if (ids.length === 0) continue

    // A lane takes from the right (BRPOP): the right end is the front of its queue
    if (isUrgent) await client.rPush(REDIS_KEYS.queues[lane], ids)
    else await client.lPush(REDIS_KEYS.queues[lane], ids)
  }
  await Promise.all(
    jobs.map(({ params, ...rest }) => {
      const brief: Engine.JobBrief = { ...rest, place: briefPlace(params) }
      return publishEvent({ type: "job", id: brief.id, status: "queued", brief })
    })
  )
}

/**
 * Takes waiting jobs back off the queue, e.g. when they are canceled or deleted before they start.
 */
export async function dequeueJobs(ids: string[]) {
  const client = await redis()
  await Promise.all(
    ids.flatMap((id) =>
      Object.values(REDIS_KEYS.queues).map((queue) => client.lRem(queue, 0, id))
    )
  )
}

/**
 * Asks the worker to stop the job it is running. A job that isn't running is ignored there.
 */
export async function requestCancel(id: string) {
  const client = await redis()
  const control: Engine.Control = { type: "cancel", id }
  await client.publish(REDIS_KEYS.control, JSON.stringify(control))
}

/**
 * Asks the worker to rent the GPU pod or let it go. The worker reports how it goes in its status.
 */
export async function requestPodSwitch(action: "start" | "stop") {
  const client = await redis()
  const control: Engine.Control = { type: "pod", action }
  await client.publish(REDIS_KEYS.control, JSON.stringify(control))
}

/**
 * Asks the worker to have ComfyUI on this PC let go of the models it holds in VRAM.
 */
export async function requestComfyFree() {
  const client = await redis()
  const control: Engine.Control = { type: "comfy-free" }
  await client.publish(REDIS_KEYS.control, JSON.stringify(control))
}

/**
 * Switches ComfyUI on this PC letting go of its models after an idle hour on or off. The worker keeps the
 * choice.
 */
export async function requestComfyAutoFree(isOn: boolean) {
  const client = await redis()
  const control: Engine.Control = { type: "comfy-auto-free", isOn }
  await client.publish(REDIS_KEYS.control, JSON.stringify(control))
}

/**
 * The worker's last report, or `null` when it hasn't reported within the TTL (it isn't running).
 */
export async function readEngineStatus() {
  const client = await redis()
  const stored = await client.get(REDIS_KEYS.engine)

  return stored ? (JSON.parse(stored) as Engine.Status) : null
}

/**
 * Stores the worker's status for the app's first render and streams it to open browsers.
 */
export async function writeEngineStatus(engine: Engine.Status) {
  const client = await redis()
  await client.set(REDIS_KEYS.engine, JSON.stringify(engine), {
    expiration: { type: "EX", value: ENGINE_STATUS_TTL_SECONDS }
  })
  await publishEvent({ type: "engine", engine })
}
