import { z } from "zod"

import {
  ASPECTS,
  CAPTION_MAX_PROMPT_LENGTH,
  CAPTION_MODES,
  CAPTION_STYLES,
  IMAGE_COUNTS,
  IMAGE_SAMPLERS,
  IMAGE_TIERS,
  LORA_STRENGTH,
  MAX_REFERENCES,
  REDRAW_DENOISE,
  VIDEO_RESOLUTIONS,
  VIDEO_SECONDS,
  VIDEO_SETTINGS,
  VOICE_MAX_LINE_LENGTH,
  VOICE_MAX_LINES,
  VOICE_REFERENCE_TEXT_MAX
} from "@/constants"
import { scriptLines } from "@/libs/job"
import { voiceCloning, voiceFamily } from "@/libs/voice-model"

/**
 * Seeds stay under 2^48 so they survive JSON and JavaScript numbers exactly. `null` asks for a random one.
 */
const seed = z
  .number()
  .int()
  .min(0)
  .max(2 ** 48)
  .nullable()

const prompt = z.string().trim().min(1, { error: "Describe what you want" }).max(4_000)

/**
 * Where an Image or Caption job runs: this PC, or the GPU pod.
 */
const place = z.enum(["local", "pod"] satisfies Engine.Place[])

const literals = <T extends number>(values: readonly T[]) =>
  z.union(values.map((value) => z.literal(value)))

export const imageValidator = z
  .object({
    kind: z.literal("image"),
    place,
    prompt,
    negative: z.string().trim().max(2_000),
    references: z.array(z.uuid()).max(MAX_REFERENCES.image),
    model: z.string().min(1, { error: "Pick a model" }),
    textEncoder: z.string().min(1, { error: "Pick a text encoder" }),
    // `null` follows the first reference image
    aspect: z.enum(ASPECTS).nullable(),
    tier: z.enum(IMAGE_TIERS),
    count: literals(IMAGE_COUNTS),
    steps: z.number().int().min(1).max(100),
    cfg: z.number().min(1).max(15),
    // `null` is "Auto": the sampler that suits the mode
    sampler: z.enum(IMAGE_SAMPLERS).nullable(),
    // `null` runs the model without one; the strength is kept either way, for the next pick
    lora: z.string().min(1).nullable(),
    loraStrength: z.number().min(LORA_STRENGTH.min).max(LORA_STRENGTH.max),
    // Only read when the model redraws its reference image (Anima); kept either way, for the next one
    denoise: z.number().min(REDRAW_DENOISE.min).max(REDRAW_DENOISE.max),
    seed,
    shouldRemoveBackground: z.boolean()
  })
  .refine((value) => value.aspect !== null || value.references.length > 0, {
    error: "Pick a size, or add a reference image to follow",
    path: ["aspect"]
  })

export type ImageValidator = z.infer<typeof imageValidator>

export const videoValidator = z.object({
  kind: z.literal("video"),
  model: z.string().min(1, { error: "Pick a model" }),
  prompt,
  references: z.array(z.uuid()).max(MAX_REFERENCES.video),
  seconds: literals(VIDEO_SECONDS),
  resolution: literals(VIDEO_RESOLUTIONS),
  // Only used without a reference; the image decides the shape otherwise
  aspect: z.enum(ASPECTS),
  isStaticCamera: z.boolean(),
  hasSound: z.boolean(),
  steps: z.number().int().min(VIDEO_SETTINGS.steps.min).max(VIDEO_SETTINGS.steps.max),
  seed,
  shouldSaveFrames: z.boolean(),
  shouldRemoveBackground: z.boolean()
})

export type VideoValidator = z.infer<typeof videoValidator>

export const cutoutValidator = z.object({
  kind: z.literal("cutout"),
  references: z
    .array(z.uuid())
    .min(1, { error: "Add at least one image" })
    .max(MAX_REFERENCES.cutout)
})

export type CutoutValidator = z.infer<typeof cutoutValidator>

export const upscaleValidator = z.object({
  kind: z.literal("upscale"),
  place,
  references: z
    .array(z.uuid())
    .min(1, { error: "Add at least one image" })
    .max(MAX_REFERENCES.upscale)
})

export type UpscaleValidator = z.infer<typeof upscaleValidator>

export const voiceValidator = z
  .object({
    kind: z.literal("voice"),
    model: z.string().min(1, { error: "Pick a model" }),
    // The script: every non-empty line is spoken as its own clip
    prompt: z
      .string()
      .trim()
      .min(1, { error: "Write at least one line to speak" })
      .refine((value) => scriptLines(value).length <= VOICE_MAX_LINES, {
        error: `At most ${VOICE_MAX_LINES} lines per job`
      })
      .refine(
        (value) =>
          scriptLines(value).every((line) => line.length <= VOICE_MAX_LINE_LENGTH),
        {
          error: `Keep each line under ${VOICE_MAX_LINE_LENGTH} characters, or it gets cut off`
        }
      ),
    // A preset's id, or "custom"
    voice: z.string().min(1).max(40),
    description: z.string().trim().min(1, { error: "Describe the voice" }).max(600),
    seed,
    // A recording to clone (an audio upload), and what is said in it
    reference: z.uuid().nullable(),
    referenceText: z.string().trim().max(VOICE_REFERENCE_TEXT_MAX)
  })
  .superRefine((value, context) => {
    const cloning = voiceCloning(voiceFamily(value.model))
    if (cloning === "required" && !value.reference) {
      context.addIssue({
        code: "custom",
        path: ["reference"],
        message: "Qwen3-TTS Base speaks in the voice of a recording: add one"
      })
    }
    if (cloning === "none" && value.reference) {
      context.addIssue({
        code: "custom",
        path: ["reference"],
        message: "This model can't clone a recording: remove it, or pick another model"
      })
    }
  })

export type VoiceValidator = z.infer<typeof voiceValidator>

export const captionValidator = z
  .object({
    kind: z.literal("caption"),
    place,
    model: z.string().min(1, { error: "Pick a model" }),
    // What the model is told about the image: optional guidance for prompts, the question for an answer
    prompt: z.string().trim().max(CAPTION_MAX_PROMPT_LENGTH),
    // One job per image
    references: z
      .array(z.uuid())
      .min(1, { error: "Add at least one image" })
      .max(MAX_REFERENCES.caption),
    mode: z.enum(CAPTION_MODES),
    style: z.enum(CAPTION_STYLES)
  })
  .refine((value) => value.mode !== "answer" || value.prompt.length > 0, {
    error: "Write what the model should answer",
    path: ["prompt"]
  })

export type CaptionValidator = z.infer<typeof captionValidator>

export const jobValidator = z.discriminatedUnion("kind", [
  imageValidator,
  videoValidator,
  cutoutValidator,
  upscaleValidator,
  voiceValidator,
  captionValidator
])

export type JobValidator = z.infer<typeof jobValidator>

export const jobIdValidator = z.object({ id: z.uuid() })
