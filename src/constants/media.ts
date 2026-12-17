export const JOB_KINDS = [
  "image",
  "video",
  "cutout",
  "upscale",
  "voice",
  "caption",
  "chat",
  "speech"
] as const satisfies readonly Media.JobKind[]

/**
 * The forms on the studio page's mode switch. Caption is in the header instead.
 */
export const STUDIO_MODES = [
  "image",
  "video",
  "voice",
  "tools"
] as const satisfies readonly Media.StudioMode[]

/**
 * The kinds of job the studio page lists along the bottom of its canvas: what its forms make.
 */
export const STUDIO_JOB_KINDS = [
  "image",
  "video",
  "cutout",
  "upscale",
  "voice"
] as const satisfies readonly Media.JobKind[]

/**
 * The tools of the studio's Tools form, in the order it offers them.
 */
export const IMAGE_TOOLS = [
  "cutout",
  "upscale"
] as const satisfies readonly Media.ImageTool[]

export const IMAGE_TOOL_LABELS: Record<Media.ImageTool, string> = {
  cutout: "Remove background",
  upscale: "Upscale"
}

export const JOB_KIND_LABELS: Record<Media.JobKind, string> = {
  image: "Image",
  video: "Animate",
  cutout: "Cutout",
  upscale: "Upscale",
  voice: "Voice",
  caption: "Caption",
  chat: "Chat",
  speech: "Speech"
}

/**
 * The kinds of job switched off for now (the owner's call, 2026-12-14). Caption and Chat are gone from the
 * header and their pages answer 404; Animate's tab and every button that leads to its form are disabled;
 * the server refuses all of them. Their models were deleted from the pod's volume, so bringing one back
 * means downloading its models again (`pod/download.py`, `pod/download-video.sh`) before taking it out of
 * this list.
 */
export const PAUSED_KINDS: readonly Media.JobKind[] = [
  "video",
  "caption",
  "chat",
  "speech"
]

/**
 * What a form or an action says about a paused kind.
 */
export const PAUSED_NOTE = "This is switched off for now."

export const JOB_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "canceled"
] as const satisfies readonly Media.JobStatus[]

export const JOB_STATUS_LABELS: Record<Media.JobStatus, string> = {
  queued: "Queued",
  running: "Running",
  succeeded: "Done",
  failed: "Failed",
  canceled: "Canceled"
}

/**
 * Jobs the worker still has to finish.
 */
export const ACTIVE_JOB_STATUSES: readonly Media.JobStatus[] = ["queued", "running"]

export const ASPECTS = [
  "1:1",
  "3:4",
  "2:3",
  "9:16",
  "4:3",
  "3:2",
  "16:9"
] as const satisfies readonly Media.Aspect[]

export const IMAGE_TIERS = [
  "standard",
  "large",
  "extra"
] as const satisfies readonly Media.ImageTier[]

export const IMAGE_TIER_LABELS: Record<Media.ImageTier, string> = {
  standard: "Standard",
  large: "Large",
  extra: "Extra"
}

/**
 * Output size per aspect and tier, as `[width, height]`. Every side is a multiple of 32, the grid
 * Qwen-Image 2.1 works on. Standard is about 1 megapixel, the size the model is most reliable at.
 */
export const IMAGE_SIZES: Record<
  Media.Aspect,
  Record<Media.ImageTier, readonly [number, number]>
> = {
  "1:1": { standard: [1024, 1024], large: [1344, 1344], extra: [1408, 1408] },
  "3:4": { standard: [864, 1152], large: [1120, 1472], extra: [1216, 1600] },
  "2:3": { standard: [832, 1248], large: [1056, 1568], extra: [1120, 1696] },
  "9:16": { standard: [736, 1280], large: [928, 1664], extra: [1024, 1792] },
  "4:3": { standard: [1152, 864], large: [1472, 1120], extra: [1600, 1216] },
  "3:2": { standard: [1248, 832], large: [1568, 1056], extra: [1696, 1120] },
  "16:9": { standard: [1280, 736], large: [1664, 928], extra: [1792, 1024] }
}

/**
 * The long side of an upscaled image, in pixels: 1920, so 16:9 comes out as 1080p.
 */
export const IMAGE_UPSCALE_LONG_SIDE = 1920

/**
 * How far an image's shape may be from an aspect and still count as it when upscaled: 3%. The Image form's
 * sizes are on a 32px grid and so a little off their ratio (1280 × 736 is 1.74, 16:9 is 1.78).
 */
export const IMAGE_UPSCALE_ASPECT_TOLERANCE = 0.03

/**
 * An upscaled image's size per aspect, as `[width, height]`: the exact ratio at `IMAGE_UPSCALE_LONG_SIDE`.
 * An image close to one of these shapes is upscaled to it, the difference cropped from the edges
 * (`upscaleSize`).
 */
export const IMAGE_UPSCALE_SIZES: Record<Media.Aspect, readonly [number, number]> = {
  "1:1": [1920, 1920],
  "3:4": [1440, 1920],
  "2:3": [1280, 1920],
  "9:16": [1080, 1920],
  "4:3": [1920, 1440],
  "3:2": [1920, 1280],
  "16:9": [1920, 1080]
}

export const IMAGE_COUNTS = [1, 2, 4] as const

/**
 * Sampling steps behind the Quality control. 35 is what the Qwen-Image 2.1 model card recommends.
 */
export const IMAGE_QUALITIES = [
  { id: "draft", label: "Draft", steps: 20 },
  { id: "standard", label: "Standard", steps: 35 },
  { id: "fine", label: "Fine", steps: 50 }
] as const

export const IMAGE_SAMPLERS = [
  "euler_ancestral",
  "euler",
  "dpmpp_2m",
  "er_sde"
] as const satisfies readonly Media.ImageSampler[]

export const IMAGE_SAMPLER_LABELS: Record<Media.ImageSampler, string> = {
  euler_ancestral: "Euler a",
  euler: "Euler",
  dpmpp_2m: "DPM++ 2M",
  er_sde: "ER SDE"
}

/**
 * The sampler a job runs with when none is picked ("Auto").
 *
 * - A new image uses `er_sde`, which the Qwen-Image 2.1 model card recommends.
 * - An edit uses `euler`: `er_sde` gave burnt, over-sharpened results with reference images on this setup.
 */
export const IMAGE_DEFAULT_SAMPLERS = {
  create: "er_sde",
  edit: "euler"
} as const satisfies Record<string, Media.ImageSampler>

/**
 * In the order the Image form lists their models. The first family that is installed is the default: its
 * first model is what the form starts on.
 * MOSS-Image leads because its pictures came out best when the owner compared the families. Anima, added
 * on 2026-12-09 for an artist's style LoRA, comes last.
 */
export const IMAGE_FAMILIES = [
  "moss",
  "qwen",
  "anima"
] as const satisfies readonly Media.ImageFamily[]

export const IMAGE_FAMILY_LABELS: Record<Media.ImageFamily, string> = {
  qwen: "Qwen-Image 2.1",
  moss: "MOSS-Image",
  anima: "Anima"
}

export const IMAGE_DEFAULTS = {
  steps: 35,
  cfg: 5,
  count: 1,
  tier: "standard"
} as const satisfies Partial<Media.ImageParams>

type ImageSampling = {
  steps: number
  cfg: number
  qualities: readonly { id: string; label: string; steps: number }[]
  samplers: { create: Media.ImageSampler; edit: Media.ImageSampler }
  /**
   * How the family takes reference images: by itself, with its edit LoRA installed, as the one picture
   * it redraws (`redraw`: image to image, at `REDRAW_DENOISE`), or not at all.
   */
  editing: "built-in" | "lora" | "redraw" | "none"
  /**
   * The steps and guidance an edit starts from, when they differ from a new image's.
   */
  edit?: { steps: number; cfg: number }
}

/**
 * How each family is sampled when the form is left alone, and what it can do.
 *
 * - Qwen-Image 2.1: the values above, from its model card and from testing.
 * - MOSS-Image: 25 steps at CFG 2.5 with `er_sde`, the settings of ComfyUI's own workflow for it; 50 steps
 *   is what the original pipeline runs. It edits with a separate edit LoRA, whose author's settings are
 *   30 steps at CFG 4 with `euler`. That guidance is part of how the LoRA works: lower, and things that
 *   were not asked for start to appear in the picture.
 * - Anima: 30 steps at CFG 4 with `er_sde`, as the owner's artist runs it and as ComfyUI's own workflow
 *   does (with `euler`); tested on 2026-12-09 at 896 × 1152, about 12 s an image on the RTX 5080. It can't
 *   edit the way the others do, only redraw one image: start from that picture and draw over it partway,
 *   so its pose and layout stay and the line work becomes the model's (and its LoRA's).
 */
export const IMAGE_FAMILY_SAMPLING: Record<Media.ImageFamily, ImageSampling> = {
  qwen: {
    steps: IMAGE_DEFAULTS.steps,
    cfg: IMAGE_DEFAULTS.cfg,
    qualities: IMAGE_QUALITIES,
    samplers: IMAGE_DEFAULT_SAMPLERS,
    editing: "built-in"
  },
  moss: {
    steps: 25,
    cfg: 2.5,
    qualities: [
      { id: "draft", label: "Draft", steps: 16 },
      { id: "standard", label: "Standard", steps: 25 },
      { id: "fine", label: "Fine", steps: 50 }
    ],
    samplers: { create: "er_sde", edit: "euler" },
    editing: "lora",
    edit: { steps: 30, cfg: 4 }
  },
  anima: {
    steps: 30,
    cfg: 4,
    qualities: [
      { id: "draft", label: "Draft", steps: 20 },
      { id: "standard", label: "Standard", steps: 30 },
      { id: "fine", label: "Fine", steps: 40 }
    ],
    samplers: { create: "er_sde", edit: "er_sde" },
    editing: "redraw"
  }
}

/**
 * What an Anima image is told to keep out when the negative prompt is left empty: the negative of ComfyUI's
 * own Anima workflow. The model was trained on quality and score tags, so the low ones are what to steer
 * away from.
 */
export const ANIMA_NEGATIVE =
  "worst quality, low quality, score_1, score_2, score_3, blurry, jpeg artifacts, sepia"

/**
 * What a MOSS-Image edit is told to keep out when the negative prompt is left empty. At the guidance an
 * edit runs with, the negative side is always read, so it must say something. This is the line the edit
 * LoRA's author ships, without its first word ("nsfw"): what subject matter to keep out is the user's to
 * write.
 */
export const MOSS_EDIT_NEGATIVE = "worst quality, bad anatomy, watermark, jpeg artifact"

/**
 * How strongly a LoRA is applied: the range the form offers, and where it starts. Most LoRA cards suggest
 * 0.7 to 0.9; above 1 the LoRA's look takes over the image.
 */
export const LORA_STRENGTH = { min: 0, max: 2, step: 0.05, initial: 0.8 } as const

/**
 * How much of the picture a redraw (Anima with a reference image) draws anew: the sampler's denoise, the
 * range the form offers and where it starts. Tried on 2026-12-17 on a 16:9 character picture with the
 * artist's LoRA: 0.45 kept the pose exactly and changed the line work; at 0.55 small things began to
 * change, and from 0.65 the pose moved. 1 ignores the picture.
 */
export const REDRAW_DENOISE = { min: 0.05, max: 1, step: 0.05, initial: 0.45 } as const

export const MAX_REFERENCES = {
  image: 4,
  video: 1,
  cutout: 12,
  upscale: 12,
  caption: 8
} as const

/**
 * The lengths the Animate form offers. MiniMax-H3 is made for up to about 15 seconds in one go.
 */
export const VIDEO_SECONDS = [1, 2, 3, 5, 10, 15] as const

export const VIDEO_RESOLUTIONS = [
  480, 720
] as const satisfies readonly Media.VideoResolution[]

/**
 * Pixel budget per resolution: the width and height are solved from it and the aspect ratio.
 */
export const VIDEO_AREAS: Record<Media.VideoResolution, number> = {
  480: 832 * 480,
  720: 1280 * 720
}

/**
 * What the Animate form and the worker need to know about MiniMax-H3 (Sakura's GGUF build, on sd-cli).
 *
 * - `fps`: the frame rate it was made for, which the video and its sprite sheets play at
 * - `frameStep`: its grid in time; a 2-second request of 49 frames came out as 56, so lengths are asked
 *   for in whole steps
 * - `sizeStep`: the grid the width and height are rounded to
 * - `steps`: the build is distilled to 8 steps at CFG 1, what its card runs; 4 still gives a rough look
 */
export const VIDEO_SETTINGS = {
  fps: 24,
  frameStep: 8,
  sizeStep: 32,
  steps: { min: 4, max: 16, initial: 8 },
  cfg: 1
} as const

/**
 * Added to the prompt when the Animate form asks for a camera that stays put.
 */
export const STATIC_CAMERA_PROMPT = "Static camera, the camera does not move."

/**
 * A voice job speaks one clip per line of its script.
 *
 * The model stops at about 30 seconds of audio, which is roughly 160 Japanese characters at a normal pace;
 * a longer line would be cut off mid-sentence.
 */
export const VOICE_MAX_LINES = 20
export const VOICE_MAX_LINE_LENGTH = 160

/**
 * The first is the default: its notes are what the Voice form shows before a model is picked, and its
 * model is the one `TTS_MODEL_DIR` names unless set otherwise. The model folders themselves are listed
 * by the worker.
 */
export const VOICE_FAMILIES = [
  "voxcpm",
  "qwen",
  "qwen-base"
] as const satisfies readonly Media.VoiceFamily[]

/**
 * How long a recording to clone can be. A clean 5 to 15 seconds of one speaker is what the models want;
 * a longer upload is cut to this length in the browser.
 */
export const VOICE_REFERENCE_MAX_SECONDS = 30
export const VOICE_REFERENCE_TEXT_MAX = 500

type VoicePreset = { id: string; label: string; description: string }

/**
 * Voices to start from. Both families make a voice up from a free description, so a preset says who is
 * speaking, in plain words.
 */
export const VOICE_PRESETS: readonly VoicePreset[] = [
  {
    id: "girl",
    label: "Girl · bright",
    description:
      "A high school girl with a bright, clear and fairly high-pitched voice. She speaks cheerfully, at a natural pace."
  },
  {
    id: "woman",
    label: "Woman · calm",
    description:
      "A woman in her thirties with a calm, warm, mid-pitched voice. She speaks gently and a little slowly."
  },
  {
    id: "boy",
    label: "Boy · lively",
    description:
      "A teenage boy with a light, energetic voice. He speaks quickly and with enthusiasm."
  },
  {
    id: "man",
    label: "Man · deep",
    description:
      "A man in his forties with a deep, steady voice. He speaks calmly and with authority."
  }
]

/**
 * What the Voice form says about a family: which languages its script can be in, what to write as a
 * description, what the description can and can't do, and what it does with a recording to clone.
 */
export const VOICE_FAMILY_NOTES: Record<
  Media.VoiceFamily,
  { languages: string; placeholder: string; hint: string; reference: string }
> = {
  "qwen": {
    languages: "Japanese",
    placeholder:
      "Who is speaking, in plain words: age, gender, how high or low the voice is, the mood, the pace.",
    hint: "The voice is made up from the description, so it can be anyone: a girl, an old man, a narrator. Every line is made up afresh, so the lines of one job can differ a little.",
    reference:
      "Qwen3-TTS VoiceDesign only makes voices up. To clone a recording, pick Qwen3-TTS Base or VoxCPM2."
  },
  "qwen-base": {
    languages: "Japanese",
    placeholder: "Not used: Qwen3-TTS Base speaks in the recording's voice.",
    hint: "Qwen3-TTS Base can't make a voice up: it speaks in the voice of the recording above, and the description isn't used.",
    reference:
      "Needed: every line is spoken in this voice. With what the recording says written below, the clone is closer."
  },
  "voxcpm": {
    languages: "Japanese, Thai and 28 more",
    placeholder:
      "Who is speaking, in plain words: age, gender, how high or low the voice is, the mood, the pace.",
    hint: "The voice is made up from the description, so it can be anyone. The first line sets the voice and the other lines copy it. The model works out the script's language by itself.",
    reference:
      "Optional: with a recording, every line is spoken in its voice and the description isn't used. With what it says written below, the clone is closer."
  }
}

/**
 * The `voice` of a job whose description was written or edited by hand.
 */
export const VOICE_CUSTOM = "custom"

export const CAPTION_MODES = [
  "prompts",
  "answer"
] as const satisfies readonly Media.CaptionMode[]

export const CAPTION_MODE_LABELS: Record<Media.CaptionMode, string> = {
  prompts: "Prompts",
  answer: "Answer"
}

export const CAPTION_STYLES = [
  "prose",
  "tags"
] as const satisfies readonly Media.CaptionStyle[]

export const CAPTION_STYLE_LABELS: Record<Media.CaptionStyle, string> = {
  prose: "Sentences",
  tags: "Tags"
}

export const CAPTION_MAX_PROMPT_LENGTH = 2_000

/**
 * Reference images are re-encoded in the browser before upload: PNG, at most this many pixels on a side.
 */
export const UPLOAD_MAX_SIDE = 2048
export const UPLOAD_MAX_BYTES = 24 * 1024 * 1024

export const GALLERY_PAGE_SIZE = 36

/**
 * The gallery's filters, the first being what it opens on.
 */
export const GALLERY_KINDS = [
  "image",
  "video",
  "audio",
  "cutout"
] as const satisfies readonly Media.GalleryKind[]

/**
 * How many jobs a recent strip holds: about two rows' worth, the rest is the gallery's.
 */
export const RECENT_JOBS = 24
