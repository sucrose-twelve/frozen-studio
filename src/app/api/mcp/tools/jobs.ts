import { setTimeout as sleep } from "node:timers/promises"

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"

import { readEngine } from "@/actions/engine/read"
import { createJob, rerollJob } from "@/actions/jobs/create"
import { deleteJob } from "@/actions/jobs/delete"
import { readJob, readRecentJobs } from "@/actions/jobs/read"
import { cancelJob } from "@/actions/jobs/update"
import {
  ACTIVE_JOB_STATUSES,
  ASPECTS,
  IMAGE_COUNTS,
  IMAGE_DEFAULTS,
  IMAGE_SAMPLERS,
  IMAGE_TIERS,
  LORA_STRENGTH,
  REDRAW_DENOISE,
  STUDIO_JOB_KINDS,
  VOICE_CUSTOM,
  VOICE_PRESETS
} from "@/constants"
import {
  imageFamily,
  imageSamplingDefaults,
  listImageModels,
  textEncodersFor
} from "@/libs/image-model"
import { modelsOn } from "@/libs/place"

import {
  errorResult,
  jobIdInput,
  jsonResult,
  placeInput,
  toClientAsset,
  toClientJob
} from "../utils"

/**
 * The longest `get_job` holds a request open for. MCP clients built on the official SDK give up on a call
 * after 60 s by default, so a wait stays under that; a longer job is waited for by asking again.
 */
const MAX_WAIT_SECONDS = 55

/**
 * How often `get_job` looks at the job while it waits.
 */
const POLL_MS = 1_000

const seedInput = z
  .number()
  .int()
  .min(0)
  .max(2 ** 48)
  .optional()
  .describe("A fixed seed to repeat a result; leave out for a random one")

const referencesInput = (what: string) =>
  z
    .array(z.uuid())
    .describe(`Asset ids of ${what}: uploads (upload_file) or earlier results`)

/**
 * What `createJob` answers, as a tool's answer: the new job ids and how to follow them, or why not.
 */
function queuedResult(result: Awaited<ReturnType<typeof createJob>>) {
  if (!result.ok) {
    return errorResult(result.message, "errors" in result ? result.errors : undefined)
  }
  return jsonResult({
    jobIds: result.ids,
    note: "Queued. Call get_job with wait_seconds to wait for each result."
  })
}

/**
 * The tools that queue, follow, repeat, stop and delete jobs. Chat and Caption are left out.
 *
 * @param origin - Where the app answered this request, for the full URLs of results
 */
export function registerJobTools(server: McpServer, origin: string) {
  server.registerTool(
    "create_image",
    {
      title: "Create an image",
      description:
        "Queues an image job, like the studio's Image form. Only the prompt is required: the model defaults to the first one installed where it runs, and steps/cfg to that model family's own. With references, Qwen-Image edits them and Anima redraws its one reference. Model, text encoder and LoRA names are exact file names from list_options.",
      inputSchema: {
        prompt: z.string().describe("What to draw"),
        negative: z
          .string()
          .optional()
          .describe("What to keep out; empty uses the model's own"),
        place: placeInput,
        model: z
          .string()
          .optional()
          .describe("An image model file name from list_options"),
        textEncoder: z
          .string()
          .optional()
          .describe("Defaults to the model family's first"),
        references: referencesInput("images to edit or redraw").optional(),
        aspect: z
          .enum(ASPECTS)
          .optional()
          .describe('Defaults to "3:4"; with references, the first reference\'s shape'),
        tier: z
          .enum(IMAGE_TIERS)
          .optional()
          .describe('Size tier, default "standard" (~1 MP)'),
        count: z
          .union(IMAGE_COUNTS.map((value) => z.literal(value)))
          .optional()
          .describe("How many images, default 1"),
        steps: z.number().int().min(1).max(100).optional(),
        cfg: z.number().min(1).max(15).optional(),
        sampler: z
          .enum(IMAGE_SAMPLERS)
          .optional()
          .describe("Leave out for the one that suits"),
        lora: z.string().optional().describe("A LoRA file name of the model's family"),
        loraStrength: z.number().min(LORA_STRENGTH.min).max(LORA_STRENGTH.max).optional(),
        denoise: z
          .number()
          .min(REDRAW_DENOISE.min)
          .max(REDRAW_DENOISE.max)
          .optional()
          .describe(
            `How much of a redrawn reference is drawn anew (Anima only), default ${REDRAW_DENOISE.initial}`
          ),
        seed: seedInput,
        removeBackground: z
          .boolean()
          .optional()
          .describe("Also make a transparent cutout of each result")
      }
    },
    async (input) => {
      const place = input.place ?? "local"
      const references = input.references ?? []
      const installed = modelsOn(await readEngine(), place)?.image

      const model = input.model ?? listImageModels(installed)[0]
      if (!model) {
        return errorResult(
          `No image model is known on ${place === "pod" ? "the pod" : "this PC"}: is the worker running, with ComfyUI up?`
        )
      }
      const family = imageFamily(model)
      const textEncoder =
        input.textEncoder ?? textEncodersFor(installed?.[family])[0] ?? ""
      const sampling = imageSamplingDefaults(family, references.length > 0)

      return queuedResult(
        await createJob({
          kind: "image",
          place,
          prompt: input.prompt,
          negative: input.negative ?? "",
          references,
          model,
          textEncoder,
          aspect: input.aspect ?? (references.length > 0 ? null : "3:4"),
          tier: input.tier ?? IMAGE_DEFAULTS.tier,
          count: input.count ?? IMAGE_DEFAULTS.count,
          steps: input.steps ?? sampling.steps,
          cfg: input.cfg ?? sampling.cfg,
          sampler: input.sampler ?? null,
          lora: input.lora ?? null,
          loraStrength: input.loraStrength ?? LORA_STRENGTH.initial,
          denoise: input.denoise ?? REDRAW_DENOISE.initial,
          seed: input.seed ?? null,
          shouldRemoveBackground: input.removeBackground ?? false
        })
      )
    }
  )

  server.registerTool(
    "create_voice",
    {
      title: "Create voice lines",
      description:
        "Queues a voice job, like the studio's Voice form: each non-empty line of the script becomes one clip. The voice is a preset id or a description of the speaker in plain words; or a recording to clone (an audio upload from upload_file). Which models can clone is in list_options.",
      inputSchema: {
        script: z.string().describe("The lines to speak, one clip per line"),
        model: z
          .string()
          .optional()
          .describe("A voice model from list_options; default the first"),
        voice: z
          .string()
          .optional()
          .describe(
            `A preset id (${VOICE_PRESETS.map((preset) => preset.id).join(", ")}); default the first`
          ),
        description: z
          .string()
          .optional()
          .describe("Who is speaking, in plain words; replaces the preset"),
        reference: z.uuid().optional().describe("An audio upload to clone the voice of"),
        referenceText: z.string().optional().describe("What is said in the recording"),
        seed: seedInput
      }
    },
    async (input) => {
      const engine = await readEngine()
      const model = input.model ?? engine?.models.voice?.models[0]
      if (!model) {
        return errorResult("No voice model is known: is the worker running?")
      }

      const preset = input.voice
        ? VOICE_PRESETS.find((item) => item.id === input.voice)
        : VOICE_PRESETS[0]
      if (input.voice && !preset) {
        return errorResult(
          `No voice preset "${input.voice}". Pick one from list_options, or write a description.`
        )
      }

      return queuedResult(
        await createJob({
          kind: "voice",
          model,
          prompt: input.script,
          voice: input.description ? VOICE_CUSTOM : (preset?.id ?? VOICE_CUSTOM),
          description: input.description ?? preset?.description ?? "",
          seed: input.seed ?? null,
          reference: input.reference ?? null,
          referenceText: input.referenceText ?? ""
        })
      )
    }
  )

  server.registerTool(
    "cutout_images",
    {
      title: "Remove backgrounds",
      description:
        "Queues one cutout job per image, like the Tools form: each result is a transparent copy of the image.",
      inputSchema: { images: referencesInput("the images to cut out") }
    },
    async (input) =>
      queuedResult(await createJob({ kind: "cutout", references: input.images }))
  )

  server.registerTool(
    "upscale_images",
    {
      title: "Upscale images",
      description:
        "Queues one upscale job per image, like the Tools form: each result is the image enlarged to about 2K on its long side.",
      inputSchema: { images: referencesInput("the images to upscale"), place: placeInput }
    },
    async (input) =>
      queuedResult(
        await createJob({
          kind: "upscale",
          place: input.place ?? "local",
          references: input.images
        })
      )
  )

  server.registerTool(
    "reroll_job",
    {
      title: "Reroll a job",
      description:
        "Queues a copy of a job with a new seed: the same prompt, settings and references, a different roll.",
      inputSchema: { id: jobIdInput }
    },
    async (input) => {
      const result = await rerollJob(input)
      if (!result.ok) return errorResult(result.message)

      return jsonResult({
        jobIds: [result.id],
        note: "Queued. Call get_job with wait_seconds to wait for the result."
      })
    }
  )

  server.registerTool(
    "get_job",
    {
      title: "Get a job",
      description: `A job's status, settings, error and results (each with an asset id and a URL). With wait_seconds it waits, up to ${MAX_WAIT_SECONDS} s, for a queued or running job to finish first: if it is still queued or running after that, call it again. Look at an image result with view_asset, or copy it out with save_asset.`,
      inputSchema: {
        id: jobIdInput,
        wait_seconds: z
          .number()
          .int()
          .min(0)
          .max(MAX_WAIT_SECONDS)
          .optional()
          .describe("How long to wait for the job to finish, default 0")
      },
      annotations: { readOnlyHint: true }
    },
    async (input, extra) => {
      const deadline = Date.now() + (input.wait_seconds ?? 0) * 1_000
      let job = await readJob(input.id)

      while (
        job &&
        ACTIVE_JOB_STATUSES.includes(job.status) &&
        Date.now() < deadline &&
        !extra.signal.aborted
      ) {
        await sleep(POLL_MS)
        job = await readJob(input.id)
      }

      if (!job) return errorResult("That job doesn't exist.")
      return jsonResult(toClientJob(job, origin))
    }
  )

  server.registerTool(
    "list_jobs",
    {
      title: "List recent jobs",
      description:
        "The newest jobs the studio made (image, video, voice, cutout, upscale), newest first, each with its status and a cover image.",
      inputSchema: {
        kind: z.enum(STUDIO_JOB_KINDS).optional().describe("Only this kind"),
        limit: z.number().int().min(1).max(100).optional().describe("Default 20")
      },
      annotations: { readOnlyHint: true }
    },
    async (input) => {
      const jobs = await readRecentJobs(
        input.kind ? [input.kind] : STUDIO_JOB_KINDS,
        input.limit ?? 20
      )

      return jsonResult(
        jobs.map((job) => ({
          id: job.id,
          kind: job.kind,
          status: job.status,
          prompt: job.prompt,
          createdAt: new Date(job.createdAt).toISOString(),
          cover: job.cover ? toClientAsset(job.cover, origin) : null
        }))
      )
    }
  )

  server.registerTool(
    "cancel_job",
    {
      title: "Cancel a job",
      description:
        "Stops a job: a queued one at once, a running one as soon as its engine lets go.",
      inputSchema: { id: jobIdInput }
    },
    async (input) => {
      const result = await cancelJob(input)
      return result.ok ? jsonResult({ ok: true }) : errorResult(result.message)
    }
  )

  server.registerTool(
    "delete_job",
    {
      title: "Delete a job",
      description:
        "Deletes a finished job with every file it made. This can't be undone. Uploaded references are kept.",
      inputSchema: { id: jobIdInput },
      annotations: { destructiveHint: true }
    },
    async (input) => {
      const result = await deleteJob(input)
      return result.ok ? jsonResult({ ok: true }) : errorResult(result.message)
    }
  )
}
