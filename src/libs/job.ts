import { clamp } from "es-toolkit"

import type {
  CaptionValidator,
  ImageValidator,
  VideoValidator,
  VoiceValidator
} from "@/actions/jobs/validator.zod"
import {
  ASPECTS,
  CAPTION_MODE_LABELS,
  CAPTION_STYLE_LABELS,
  IMAGE_SAMPLER_LABELS,
  IMAGE_SIZES,
  IMAGE_UPSCALE_ASPECT_TOLERANCE,
  IMAGE_UPSCALE_LONG_SIDE,
  IMAGE_UPSCALE_SIZES,
  PAUSED_KINDS,
  SPEECH_LANGUAGE_LABELS,
  VIDEO_SETTINGS
} from "@/constants"

import { imageFamily, isRedrawFamily, loraLabel } from "./image-model"
import { modelLabel } from "./model-name"
import { voiceLabel } from "./voice-model"

/**
 * Whether a kind of job is switched off for now (`PAUSED_KINDS`).
 */
export function isPausedKind(kind: Media.JobKind) {
  return PAUSED_KINDS.includes(kind)
}

/**
 * The studio form a kind of job is made with: its own for what makes something new, Tools for what works on
 * an existing image. `null` for the kinds of Caption's and the Chat page's.
 */
export function studioModeOf(kind: Media.JobKind): Media.StudioMode | null {
  switch (kind) {
    case "image":
    case "video":
    case "voice":
      return kind
    case "cutout":
    case "upscale":
      return "tools"
    default:
      return null
  }
}

/**
 * The size an image is upscaled to, as `[width, height]`, with `IMAGE_UPSCALE_LONG_SIDE` on its long side.
 * An image within `IMAGE_UPSCALE_ASPECT_TOLERANCE` of one of the aspects gets that aspect exactly (a 16:9
 * result of the Image form comes out as 1920 × 1080); any other keeps its own shape.
 */
export function upscaleSize(width: number, height: number): readonly [number, number] {
  const ratio = width / height
  const aspect = ASPECTS.find((value) => {
    const [aspectWidth, aspectHeight] = IMAGE_UPSCALE_SIZES[value]
    return (
      Math.abs(ratio / (aspectWidth / aspectHeight) - 1) <= IMAGE_UPSCALE_ASPECT_TOLERANCE
    )
  })
  if (aspect) return IMAGE_UPSCALE_SIZES[aspect]

  const long = IMAGE_UPSCALE_LONG_SIDE
  return width >= height
    ? [long, Math.round((long * height) / width)]
    : [Math.round((long * width) / height), long]
}

/**
 * A fresh seed under 2^48, the range the validators accept.
 */
export function randomSeed() {
  return Math.floor(Math.random() * 2 ** 48)
}

/**
 * Turns a validated image form into the parameters stored with the job: the pixel size behind the aspect and
 * tier, and a seed when none was given.
 *
 */
export function toImageParams(input: ImageValidator): Media.ImageParams {
  const size = input.aspect ? IMAGE_SIZES[input.aspect][input.tier] : null
  return {
    kind: "image",
    place: input.place,
    model: input.model,
    textEncoder: input.textEncoder,
    negative: input.negative,
    aspect: input.aspect,
    tier: input.tier,
    width: size?.[0] ?? null,
    height: size?.[1] ?? null,
    count: input.count,
    steps: input.steps,
    cfg: input.cfg,
    sampler: input.sampler,
    lora: input.lora ? { name: input.lora, strength: input.loraStrength } : null,
    denoise:
      input.references.length > 0 && isRedrawFamily(imageFamily(input.model))
        ? input.denoise
        : null,
    seed: input.seed ?? randomSeed(),
    shouldRemoveBackground: input.shouldRemoveBackground
  }
}

/**
 * Turns a validated Animate form into the parameters stored with the job. The steps are kept inside the
 * model's range, and cut-out frames need the frames to be saved at all.
 *
 * @param models - What the engine has installed, or `null` when the worker hasn't reported
 * @returns The parameters, or a `message` when the chosen model isn't installed
 */
export function toVideoParams(
  input: VideoValidator,
  models: Engine.Models | null
): { ok: true; params: Media.VideoParams } | { ok: false; message: string } {
  // With the worker offline the list is unknown, and the job waits in the queue either way
  if (models?.video && !models.video.models.includes(input.model)) {
    return { ok: false, message: "That video model isn't installed any more." }
  }

  return {
    ok: true,
    params: {
      kind: "video",
      model: input.model,
      seconds: input.seconds,
      resolution: input.resolution,
      aspect: input.aspect,
      isStaticCamera: input.isStaticCamera,
      hasSound: input.hasSound,
      steps: clamp(input.steps, VIDEO_SETTINGS.steps.min, VIDEO_SETTINGS.steps.max),
      seed: input.seed ?? randomSeed(),
      shouldSaveFrames: input.shouldSaveFrames,
      shouldRemoveBackground: input.shouldSaveFrames && input.shouldRemoveBackground
    }
  }
}

/**
 * The lines of a voice script that will be spoken: trimmed, without the empty ones. Each becomes one clip,
 * so its index here is the clip's position.
 */
export function scriptLines(script: string) {
  return script
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

/**
 * Turns a validated voice form into the parameters stored with the job.
 *
 * @param models - What the engine has installed, or `null` when the worker hasn't reported
 * @returns The parameters, or a `message` when the voice engine or the chosen model isn't installed
 */
export function toVoiceParams(
  input: VoiceValidator,
  models: Engine.Models | null
): { ok: true; params: Media.VoiceParams } | { ok: false; message: string } {
  if (!models?.voice) {
    return {
      ok: false,
      message: "The voice engine isn't installed, or the worker isn't running."
    }
  }
  if (!models.voice.models.includes(input.model)) {
    return { ok: false, message: "That voice model isn't installed any more." }
  }

  return {
    ok: true,
    params: {
      kind: "voice",
      model: input.model,
      voice: input.voice,
      description: input.description,
      // Said in a recording that isn't there is nothing to go on
      referenceText: input.reference ? input.referenceText : "",
      seed: input.seed ?? randomSeed()
    }
  }
}

/**
 * Turns a validated caption form into the parameters stored with each of its jobs.
 *
 * @param models - What the engine has installed, or `null` when the worker hasn't reported
 * @returns The parameters, or a `message` when the caption engine or the chosen model isn't installed
 */
export function toCaptionParams(
  input: CaptionValidator,
  models: Engine.Models | null
): { ok: true; params: Media.CaptionParams } | { ok: false; message: string } {
  if (!models?.caption) {
    return {
      ok: false,
      message: "The caption engine isn't installed, or the worker isn't running."
    }
  }
  if (!models.caption.models.includes(input.model)) {
    return { ok: false, message: "That caption model isn't installed any more." }
  }

  return {
    ok: true,
    params: {
      kind: "caption",
      place: input.place,
      model: input.model,
      mode: input.mode,
      style: input.style
    }
  }
}

/**
 * A few short facts about what a job will make and with what, shown as chips while it waits or runs
 * (`JobProgress`). The prompt is left out: it can run to paragraphs, and is shown on its own.
 *
 * @param prompt - Only read for a voice job, whose script's lines are counted
 */
export function jobDetails(prompt: string, params: Media.JobParams): string[] {
  switch (params.kind) {
    case "image": {
      const size =
        params.width && params.height
          ? `${params.width} × ${params.height}`
          : "Size of the first reference"
      const images = params.count === 1 ? "1 image" : `${params.count} images`
      const sampler = params.sampler
        ? IMAGE_SAMPLER_LABELS[params.sampler]
        : "Auto sampler"
      const extras = [
        params.lora ? `${loraLabel(params.lora.name)} ${params.lora.strength}` : null,
        params.denoise ? `redraw ${params.denoise}` : null,
        `seed ${params.seed}`,
        params.shouldRemoveBackground ? "cutout" : null
      ]

      return [
        modelLabel(params.model),
        `${size} · ${images}`,
        `${params.steps} steps · CFG ${params.cfg} · ${sampler}`,
        extras.filter(Boolean).join(" · ")
      ]
    }
    case "video":
      return [
        modelLabel(params.model),
        `${params.seconds}s · ${params.resolution}p${params.hasSound === false ? " · silent" : ""}`,
        `${params.steps} steps · seed ${params.seed}`,
        params.shouldSaveFrames
          ? params.shouldRemoveBackground
            ? "Cut-out frames"
            : "Frames"
          : ""
      ].filter(Boolean)
    case "voice": {
      const lines = scriptLines(prompt).length
      return [
        modelLabel(params.model),
        `${voiceLabel(params.voice)} voice`,
        `${lines === 1 ? "1 line" : `${lines} lines`} · seed ${params.seed}`
      ]
    }
    case "caption":
      return [
        modelLabel(params.model),
        params.mode === "prompts"
          ? `${CAPTION_MODE_LABELS.prompts} · ${CAPTION_STYLE_LABELS[params.style]}`
          : CAPTION_MODE_LABELS.answer
      ]
    case "cutout":
      return ["Background removal"]
    case "upscale":
      return ["Upscale", `To ${params.width} × ${params.height}`]
    case "chat":
      return [
        modelLabel(params.model),
        `Temperature ${params.sampling.temperature} · up to ${params.sampling.maxTokens} tokens`
      ]
    case "speech":
      return [
        params.model,
        params.messageId ? "A chat message" : "A voice sample",
        SPEECH_LANGUAGE_LABELS[params.language]
      ]
  }
}
