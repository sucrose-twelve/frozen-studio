import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"

import { readEngine } from "@/actions/engine/read"
import { switchPod } from "@/actions/engine/update"
import { readActiveJobs } from "@/actions/jobs/read"
import {
  ASPECTS,
  IMAGE_COUNTS,
  IMAGE_FAMILIES,
  IMAGE_SAMPLERS,
  IMAGE_SIZES,
  IMAGE_TIERS,
  LORA_STRENGTH,
  MAX_REFERENCES,
  PAUSED_KINDS,
  REDRAW_DENOISE,
  VOICE_PRESETS,
  VOICE_REFERENCE_MAX_SECONDS
} from "@/constants"
import {
  canEditImages,
  imageSamplingDefaults,
  maxReferences,
  textEncodersFor
} from "@/libs/image-model"
import { voiceCloning, voiceFamily } from "@/libs/voice-model"

import { errorResult, jsonResult } from "../utils"

/**
 * The image models one side has, family by family, with what each can do and starts from.
 */
function imageOptions(models: Engine.Models | null) {
  return IMAGE_FAMILIES.flatMap((family) => {
    const installed = models?.image?.[family]
    if (!installed) return []

    return {
      family,
      models: installed.models,
      textEncoders: textEncodersFor(installed),
      loras: installed.loras,
      // Every model of a family takes references the same way
      canTakeReferences: installed.models.some((model) =>
        canEditImages(model, installed)
      ),
      maxReferences: maxReferences(family),
      defaults: imageSamplingDefaults(family, false),
      editDefaults: imageSamplingDefaults(family, true)
    }
  })
}

/**
 * The tools that report on the engines and switch the GPU pod.
 */
export function registerEngineTools(server: McpServer) {
  server.registerTool(
    "get_status",
    {
      title: "Engine status",
      description:
        "Whether Frozen's worker, ComfyUI and the voice service are up, this PC's memory, the GPU pod's state and cost, and the jobs still queued or running. The worker must be running for any job to run.",
      annotations: { readOnlyHint: true }
    },
    async () => {
      const [engine, activeJobs] = await Promise.all([readEngine(), readActiveJobs()])
      if (!engine) {
        return jsonResult({
          isWorkerOnline: false,
          note: "The worker isn't running, so nothing runs: start Frozen (bun run dev, or the launcher).",
          activeJobs
        })
      }

      return jsonResult({
        isWorkerOnline: true,
        isComfyOnline: engine.isComfyOnline,
        services: engine.services,
        memory: engine.memory,
        vramUsers: engine.vramUsers,
        isPodMode: engine.isPodMode,
        pod: engine.pod,
        isPodComfyOnline: engine.podEngine?.isComfyOnline ?? null,
        runningJobIds: engine.runningJobIds,
        queued: engine.queued,
        activeJobs,
        updatedAt: new Date(engine.updatedAt).toISOString()
      })
    }
  )

  server.registerTool(
    "list_options",
    {
      title: "Models and settings",
      description:
        "What the create tools accept: the image models installed on this PC and on the pod (with their text encoders, LoRAs and default steps/cfg), the voice models and voice presets, aspects, sizes, samplers and limits. Call it before create_image or create_voice to pick exact model and LoRA file names.",
      annotations: { readOnlyHint: true }
    },
    async () => {
      const engine = await readEngine()
      if (!engine) {
        return errorResult(
          "The worker isn't running, so what is installed is unknown. Start Frozen first."
        )
      }

      return jsonResult({
        pausedKinds: PAUSED_KINDS,
        image: {
          local: imageOptions(engine.models),
          pod: engine.isPodMode ? imageOptions(engine.podEngine?.models ?? null) : null,
          aspects: ASPECTS,
          tiers: IMAGE_TIERS,
          sizes: IMAGE_SIZES,
          counts: IMAGE_COUNTS,
          samplers: IMAGE_SAMPLERS,
          loraStrength: LORA_STRENGTH,
          redrawDenoise: REDRAW_DENOISE
        },
        voice: {
          models: (engine.models.voice?.models ?? []).map((model) => ({
            model,
            cloning: voiceCloning(voiceFamily(model))
          })),
          presets: VOICE_PRESETS,
          referenceMaxSeconds: VOICE_REFERENCE_MAX_SECONDS
        },
        tools: {
          cutout: {
            isInstalled: !!engine.models.cutout,
            maxImages: MAX_REFERENCES.cutout
          },
          upscale: {
            isInstalled: !!engine.models.upscale,
            isInstalledOnPod: !!engine.podEngine?.models.upscale,
            maxImages: MAX_REFERENCES.upscale
          }
        }
      })
    }
  )

  server.registerTool(
    "switch_pod",
    {
      title: "Start or stop the GPU pod",
      description:
        'Asks the worker to rent the GPU pod (start) or let it go (stop). Starting costs money by the hour (get_status shows the cost once rented) and takes minutes: always ask the user before starting it. A job queued with place "pod" starts the pod by itself.',
      inputSchema: { action: z.enum(["start", "stop"]) },
      annotations: { destructiveHint: true, openWorldHint: true }
    },
    async (input) => {
      const result = await switchPod(input)
      if (!result.ok) return errorResult(result.message)

      return jsonResult({
        ok: true,
        note: "The worker is on it. Follow the pod's state with get_status."
      })
    }
  )
}
