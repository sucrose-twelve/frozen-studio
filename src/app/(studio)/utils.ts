import type { AssetView, JobDetail } from "@/actions/jobs/read"
import type {
  CaptionValidator,
  ImageValidator,
  VideoValidator,
  VoiceValidator
} from "@/actions/jobs/validator.zod"
import {
  IMAGE_DEFAULTS,
  IMAGE_FAMILIES,
  IMAGE_FAMILY_SAMPLING,
  IMAGE_SAMPLER_LABELS,
  LORA_STRENGTH,
  PLACE_LABELS,
  REDRAW_DENOISE,
  VIDEO_SETTINGS,
  VOICE_CUSTOM,
  VOICE_PRESETS
} from "@/constants"
import { loraLabel } from "@/libs/image-model"
import { modelLabel } from "@/libs/model-name"
import { formatElapsed } from "@/libs/utils"
import { voiceLabel } from "@/libs/voice-model"

/**
 * The Image form before a model is picked. Its sampling is the default family's; picking a model of
 * another family swaps in that family's.
 */
export const IMAGE_FORM_DEFAULTS: ImageValidator = {
  kind: "image",
  place: "local",
  prompt: "",
  negative: "",
  references: [],
  model: "",
  textEncoder: "",
  aspect: "3:4",
  tier: IMAGE_DEFAULTS.tier,
  count: IMAGE_DEFAULTS.count,
  steps: IMAGE_FAMILY_SAMPLING[IMAGE_FAMILIES[0]].steps,
  cfg: IMAGE_FAMILY_SAMPLING[IMAGE_FAMILIES[0]].cfg,
  sampler: null,
  lora: null,
  loraStrength: LORA_STRENGTH.initial,
  denoise: REDRAW_DENOISE.initial,
  seed: null,
  shouldRemoveBackground: false
}

export const VIDEO_FORM_DEFAULTS: VideoValidator = {
  kind: "video",
  model: "",
  prompt: "",
  references: [],
  seconds: 5,
  resolution: 480,
  aspect: "16:9",
  isStaticCamera: false,
  hasSound: true,
  steps: VIDEO_SETTINGS.steps.initial,
  seed: null,
  shouldSaveFrames: false,
  shouldRemoveBackground: false
}

const [FIRST_VOICE] = VOICE_PRESETS

/**
 * The Voice form before a model is picked: the first preset, which suits either family.
 */
export const VOICE_FORM_DEFAULTS: VoiceValidator = {
  kind: "voice",
  model: "",
  prompt: "",
  voice: FIRST_VOICE?.id ?? VOICE_CUSTOM,
  description: FIRST_VOICE?.description ?? "",
  seed: null,
  reference: null,
  referenceText: ""
}

export const CAPTION_FORM_DEFAULTS: CaptionValidator = {
  kind: "caption",
  place: "local",
  model: "",
  prompt: "",
  references: [],
  mode: "prompts",
  style: "prose"
}

/**
 * Why a form can't send to the pod because it knows none of the pod's models yet, or `null` when it can.
 * A pod that is off is fine, since a job starts it; its models are the ones it had when last on.
 *
 * @param what - The models, as the note names them: "image", "caption", "video"
 */
export function podModelsNote(engine: Engine.Status, hasModels: boolean, what: string) {
  if (hasModels) return null

  return engine.pod && engine.pod.state !== "on"
    ? `The pod's ${what} models show once it has been on. Start the GPU pod from the header.`
    : `No ${what} model is installed on the pod.`
}

/**
 * The text field for a seed holds digits or nothing; nothing means "pick one at random".
 */
export function parseSeed(text: string) {
  const digits = text.replace(/\D/g, "")
  return digits ? Math.min(Number(digits), 2 ** 48) : null
}

/**
 * The facts worth a chip under a result: the model (and LoRA) it was made with, its size, the settings that
 * shaped it, the seed and the run time.
 */
export function resultFacts(job: JobDetail, asset: AssetView) {
  const params = job.params
  const facts = [
    ...(params.kind === "image" || params.kind === "video"
      ? [modelLabel(params.model)]
      : []),
    ...(params.kind === "image" && params.lora ? [loraLabel(params.lora.name)] : []),
    `${asset.width} × ${asset.height}`
  ]

  if (params.kind === "image") {
    facts.push(`${params.steps} steps · CFG ${params.cfg}`)
    // Only a sampler that was picked by hand is worth a chip; "Auto" is the usual case
    if (params.sampler) facts.push(IMAGE_SAMPLER_LABELS[params.sampler])
    if (params.lora) facts.push(`LoRA ${params.lora.strength}`)
    if (params.denoise) facts.push(`Redraw ${params.denoise}`)
    if (params.place === "pod") facts.push(PLACE_LABELS.pod)
    facts.push(`seed ${params.seed}`)
  }
  if (params.kind === "upscale" && params.place === "pod") facts.push(PLACE_LABELS.pod)
  if (params.kind === "video") {
    facts.push(
      `${params.seconds}s · ${params.resolution}p`,
      `${params.steps} steps`,
      params.hasSound === false ? "silent" : "with sound",
      `seed ${params.seed}`
    )
  }
  if (job.startedAt && job.finishedAt) {
    facts.push(formatElapsed(job.finishedAt - job.startedAt))
  }

  return facts
}

/**
 * The facts worth a chip under a voice job: its voice, the seed and the run time.
 */
export function voiceFacts(job: JobDetail) {
  const facts: string[] = []
  if (job.params.kind === "voice") {
    // A job with a recording spoke in its voice, whatever preset the form was left on
    const isCloned = job.inputs.some((input) => input.kind === "audio")
    facts.push(
      isCloned ? "Cloned voice" : voiceLabel(job.params.voice),
      `seed ${job.params.seed}`
    )
  }
  if (job.startedAt && job.finishedAt) {
    facts.push(formatElapsed(job.finishedAt - job.startedAt))
  }

  return facts
}

/**
 * Whether deleting a result would leave its job with none. An image takes its cutout along, and a job only has
 * cutouts of its images (or, a cutout job, a cutout alone), so the last image is the last result.
 *
 * @param outputs - How many images the job has
 * @param results - How many results it has, images and cutouts together
 */
export function isLastResultOf(
  asset: AssetView,
  { outputs, results }: { outputs: number; results: number }
) {
  return asset.role === "output" ? outputs <= 1 : results <= 1
}

/**
 * Width over height of a picture, from the size stored with it, so a thumbnail has its shape before the
 * file loads. Anything without a picture (stored as 0 × 0) is square.
 */
export function aspectOf(asset: Pick<AssetView, "width" | "height">) {
  return asset.width > 0 && asset.height > 0 ? asset.width / asset.height : 1
}
