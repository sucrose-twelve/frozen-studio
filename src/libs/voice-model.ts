import { VOICE_PRESETS } from "@/constants"

/**
 * Which family a voice model belongs to. The folder's name is all there is to go by: Qwen3-TTS folders
 * say so, and whether they are the Base (cloning) build, and everything else is read as VoxCPM (whose
 * files `findVoiceModels` then checks for).
 */
export function voiceFamily(model: string): Media.VoiceFamily {
  if (!/qwen3.?tts/i.test(model)) return "voxcpm"
  return /base/i.test(model) ? "qwen-base" : "qwen"
}

/**
 * What a family does with a recording of a voice: clone it if one is given (VoxCPM2), clone it and
 * nothing else (Qwen3-TTS Base), or nothing at all (Qwen3-TTS VoiceDesign, which only makes voices up).
 */
export function voiceCloning(
  family: Media.VoiceFamily
): "optional" | "required" | "none" {
  return family === "voxcpm" ? "optional" : family === "qwen-base" ? "required" : "none"
}

/**
 * The name of a voice: its preset's label, or "Custom" for a description written by hand.
 */
export function voiceLabel(voice: string) {
  return VOICE_PRESETS.find((preset) => preset.id === voice)?.label ?? "Custom"
}
