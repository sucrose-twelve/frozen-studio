/**
 * Who repackaged a model, as some file and folder names start: not part of the model's name.
 */
const UPLOADERS = new Set([
  "huihui",
  "felldude",
  "mradermacher",
  "thedrummer",
  "bartowski",
  "unsloth"
])

/**
 * Parts of a file name that say how it was built or packed, not what the model is.
 */
const NOISE = new Set([
  "comfy",
  "comfyui",
  "convrot",
  "sft",
  "transformer",
  "instruct",
  "with",
  "proj",
  "i1",
  "e4m3fn",
  "scaled"
])

/**
 * Names that read better written their own way than with the first letter raised.
 */
const SPELLINGS: Record<string, string> = {
  moss: "MOSS",
  tts: "TTS",
  vae: "VAE",
  vl: "VL"
}

/**
 * A quantization of llama.cpp's (Q5_K_M, Q8_0, IQ4_XS), which spans several `_`-joined parts. Read off the
 * whole name before it is split, with the "i1" (imatrix) marker some releases put in front.
 */
const GGUF_QUANT = /(?:^|[-_.])(?:i1[-_.])?((?:IQ|Q)\d(?:_[A-Z0-9]+)*)(?=$|[-_.])/i

/**
 * A quantization written as one part: FP8, BF16, int8, 8bit, NF4.
 */
function readQuant(part: string) {
  if (/^(?:fp|bf)\d+$/i.test(part)) return part.toUpperCase()
  if (/^int\d+$/i.test(part)) return `Int${part.slice(3)}`
  if (/^\d+bit$/i.test(part)) return `${part.slice(0, -3)}-bit`
  if (/^nf4$/i.test(part)) return "NF4"
  return null
}

function spell(part: string) {
  const known = SPELLINGS[part.toLowerCase()]
  if (known) return known
  return part === part.toLowerCase() ? part.charAt(0).toUpperCase() + part.slice(1) : part
}

/**
 * Joins the name's words, with a short acronym hyphenated onto the word before it as the models write
 * themselves: "Qwen3 VL" is "Qwen3-VL", "Rocinante X" "Rocinante-X".
 */
function joinName(words: string[]) {
  return words
    .map(spell)
    .reduce<string>((name, word) => {
      if (!name) return word
      return /^[A-Z]{1,3}$/.test(word) ? `${name}-${word}` : `${name} ${word}`
    }, "")
    .replace(/\bQwen3vl\b/i, "Qwen3-VL")
    .replace(/\b(Qwen|MOSS) Image\b/i, (_, family: string) => `${family}-Image`)
}

/**
 * A readable name for a model file or folder, as the Model lists show it: its name, its size in
 * parameters, how it is quantized, and whether it is an uncensored or abliterated build, each when the name
 * says so.
 *
 * - `Huihui-Qwen3-VL-4B-Instruct-abliterated` is "Qwen3-VL 4B Abliterated"
 * - `Huihui-Qwen3-14B-abliterated-v2.i1-Q5_K_M.gguf` is "Qwen3 14B Q5_K_M Abliterated"
 * - `qwen3vl_8b_int8_convrot.safetensors` is "Qwen3-VL 8B Int8"
 * - `Qwen3-TTS-12Hz-1.7B-Base` is "Qwen3-TTS 1.7B Base": words after the size are the model's variant
 * - `qwen-image-2.1-step90000-FP8-comfy.safetensors` is "Qwen-Image 2.1 Omni FP8": `stepNNNNN` is how
 *   the Omni merge names its builds
 *
 * Who repackaged it (Huihui, mradermacher) and how it was packed (comfy, convrot) are left out, and so are
 * version marks (v2). A name of a single word (VoxCPM2) comes back as it is.
 */
export function modelLabel(fileName: string) {
  let base = fileName
    .replace(/^.*[\\/]/, "")
    .replace(/\.(safetensors|gguf|pth|ckpt)$/i, "")

  let quant: string | null = null
  const gguf = GGUF_QUANT.exec(base)
  if (gguf?.[1]) {
    quant = gguf[1].toUpperCase()
    base = base.slice(0, gguf.index) + base.slice(gguf.index + gguf[0].length)
  }

  const names: string[] = []
  const variants: string[] = []
  let size: string | null = null
  let tag: string | null = null
  let isOmni = false

  for (const part of base.split(/[-_ ]+/).filter(Boolean)) {
    const lower = part.toLowerCase()
    const partQuant = readQuant(part)

    if (/^\d+(?:\.\d+)?b$/i.test(part) && !size) size = part.toUpperCase()
    else if (lower === "uncensored" || lower === "abliterated") tag = spell(lower)
    else if (partQuant) quant ??= partQuant
    else if (/^step\d+$/i.test(part)) isOmni = true
    else if (
      UPLOADERS.has(lower) ||
      NOISE.has(lower) ||
      /^v\d+[a-z]?(?:\.i1)?$/i.test(part) ||
      /^\d+(?:\.\d+)?(?:hz|gib|gb)$/i.test(part)
    ) {
      continue
    } else if (size) variants.push(part)
    else names.push(part)
  }

  const name = joinName(names) + (isOmni ? " Omni" : "")
  const label = [name, size, ...variants.map(spell), quant, tag].filter(Boolean).join(" ")

  return label || base
}
