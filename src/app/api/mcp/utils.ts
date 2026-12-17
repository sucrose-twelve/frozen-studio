import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js"
import { z } from "zod"

import type { AssetView, JobDetail } from "@/actions/jobs/read"

/**
 * A tool's answer as JSON text, which every client can read.
 */
export function jsonResult(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] }
}

/**
 * A tool's refusal: what went wrong, in the words a form would show, with the fields at fault when there
 * are any.
 */
export function errorResult(
  message: string,
  errors?: Record<string, string[] | undefined>
): CallToolResult {
  const fields = Object.entries(errors ?? {}).flatMap(([field, messages]) =>
    (messages ?? []).map((text) => `${field}: ${text}`)
  )
  return {
    isError: true,
    content: [{ type: "text", text: [message, ...fields].join("\n") }]
  }
}

/**
 * An asset as a client outside the browser needs it: a full URL instead of a path on the site.
 *
 * @param origin - Where the app answered this request, e.g. `http://localhost:8448`
 */
export function toClientAsset(asset: AssetView, origin: string) {
  return {
    id: asset.id,
    kind: asset.kind,
    role: asset.role,
    name: asset.name,
    width: asset.width,
    height: asset.height,
    position: asset.position,
    isFavorite: asset.isFavorite,
    url: `${origin}${asset.url}`
  }
}

/**
 * A job as a client needs it, with dates as ISO strings and every asset addressed by full URL.
 */
export function toClientJob(job: JobDetail, origin: string) {
  const toIso = (time: number | null) =>
    time === null ? null : new Date(time).toISOString()
  const assets = (list: AssetView[]) => list.map((asset) => toClientAsset(asset, origin))

  return {
    id: job.id,
    kind: job.kind,
    status: job.status,
    prompt: job.prompt,
    params: job.params,
    error: job.error,
    createdAt: toIso(job.createdAt),
    startedAt: toIso(job.startedAt),
    finishedAt: toIso(job.finishedAt),
    inputs: assets(job.inputs),
    outputs: assets(job.outputs),
    cutouts: assets(job.cutouts),
    frames: assets(job.frames)
  }
}

export const jobIdInput = z.uuid().describe("A job's id")

export const placeInput = z
  .enum(["local", "pod"] satisfies Engine.Place[])
  .optional()
  .describe('Where it runs: "local" (this PC, the default) or "pod" (the rented GPU pod)')
