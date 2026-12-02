import { VIDEO_AREAS, VIDEO_SETTINGS } from "@/constants"

import { roundToStep } from "./utils"

/**
 * How many frames a video of `seconds` is asked for: whole steps of the model's grid in time, at least one.
 * Pure, so the form shows the same number the worker asks for.
 */
export function videoFrames(seconds: number) {
  const { fps, frameStep } = VIDEO_SETTINGS
  return Math.max(frameStep, Math.round((seconds * fps) / frameStep) * frameStep)
}

/**
 * The frame size for a resolution and an aspect ratio: about the resolution's pixel count, on the model's
 * grid.
 */
export function videoSize(resolution: Media.VideoResolution, aspectRatio: number) {
  const area = VIDEO_AREAS[resolution]
  const { sizeStep } = VIDEO_SETTINGS

  return {
    width: roundToStep(Math.sqrt(area * aspectRatio), sizeStep),
    height: roundToStep(Math.sqrt(area / aspectRatio), sizeStep)
  }
}

/**
 * Width over height of an aspect like "16:9".
 */
export function aspectRatioOf(aspect: Media.Aspect) {
  const [width = 1, height = 1] = aspect.split(":").map(Number)
  return width / height
}
