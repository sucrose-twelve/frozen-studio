import { POD } from "@/constants/env"

const API_URL = "https://api.runpod.io/v2"

/**
 * Runpod answers in a second or two; a minute covers a create, which waits for a machine to accept.
 */
const REQUEST_TIMEOUT_MS = 60_000

/**
 * A rented pod as Runpod's v2 API describes it, with only the fields the worker reads.
 */
export type RunpodPod = {
  id: string
  status: "PROVISIONING" | "STARTING" | "RUNNING" | "EXITED" | "ERROR" | "TERMINATED"
  cost: number
  gpu?: { id: string }
  ssh: {
    /**
     * The pod's own sshd on its published 22/tcp: what a tunnel needs. Null until it has a port.
     */
    direct: { host: string; port: number; username: string } | null
  }
}

/**
 * A request Runpod refused. `status` tells a card that isn't free (a 4xx on create) from a broken key.
 */
export class RunpodError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
  }
}

async function request<T>(pathname: string, init: RequestInit = {}): Promise<T> {
  if (!POD.apiKey) throw new Error("No Runpod API key is set (RUNPOD_API_KEY)")

  const response = await fetch(`${API_URL}${pathname}`, {
    ...init,
    headers: {
      "Authorization": `Bearer ${POD.apiKey}`,
      "Content-Type": "application/json",
      ...init.headers
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
  if (!response.ok) {
    const answer = (await response.json().catch(() => null)) as {
      message?: string
      error?: string
      detail?: string
    } | null
    const message =
      answer?.message ??
      answer?.error ??
      answer?.detail ??
      `Runpod answered ${response.status}`
    throw new RunpodError(message, response.status)
  }

  return response.status === 204 ? (undefined as T) : ((await response.json()) as T)
}

/**
 * Rents a pod on one kind of card, with the global volume mounted and nothing public but SSH.
 *
 * @param gpuType - A Runpod GPU type id, e.g. `"NVIDIA L40S"`
 * @param volumeId - The global volume with the models and the packed runtime
 * @param publicKey - The SSH key the pod lets in, for the worker's tunnel
 * @throws {RunpodError} When that card isn't free, or Runpod refuses the request
 */
export function createPod(gpuType: string, volumeId: string, publicKey: string) {
  return request<RunpodPod>("/pods", {
    method: "POST",
    body: JSON.stringify({
      name: "frozen",
      image: POD.image,
      cloud: "SECURE",
      gpu: { id: gpuType, count: 1, minCudaVersion: POD.minCudaVersion },
      disk: POD.diskGb,
      // SSH only: the engines are reached through its tunnel, never through Runpod's public proxy
      ports: ["22/tcp"],
      env: { PUBLIC_KEY: publicKey },
      mounts: { global: [{ volumeId, path: POD.volumePath }] }
    })
  })
}

export function readPod(id: string) {
  return request<RunpodPod>(`/pods/${encodeURIComponent(id)}`)
}

/**
 * Lets the pod go for good. Its disk goes with it; the global volume stays.
 */
export async function terminatePod(id: string) {
  await request<void>(`/pods/${encodeURIComponent(id)}`, { method: "DELETE" })
}
