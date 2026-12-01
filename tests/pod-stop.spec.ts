/**
 * Lets the GPU pod the worker rented go (terminates it), without the worker:
 *
 *   bun tests/pod-stop.spec.ts
 *
 * The launcher runs this when Frozen quits, before it ends the worker. Ending a process on Windows kills it
 * outright, so the worker never gets to let the pod go itself, and the pod would bill until someone noticed.
 * Does nothing when no pod is rented.
 */
import { REDIS_KEYS } from "@/constants"
import { POD } from "@/constants/env"
import { redis } from "@/libs/redis"
import { RunpodError, terminatePod } from "@/worker/runpod"

const client = await redis()
const id = await client.get(REDIS_KEYS.pod)

if (!id || !POD.apiKey) {
  console.log("No pod is rented")
} else {
  try {
    await terminatePod(id)
    console.log(`Let pod ${id} go`)
  } catch (error) {
    // Already gone is the same as let go
    if (!(error instanceof RunpodError && error.status === 404)) {
      console.error(
        `Pod ${id} couldn't be let go: ${error instanceof Error ? error.message : error}`
      )
      client.destroy()
      process.exit(1)
    }
    console.log(`Pod ${id} was already gone`)
  }
  await client.del(REDIS_KEYS.pod)
}

client.destroy()
