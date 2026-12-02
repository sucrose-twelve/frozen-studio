import fs from "node:fs"
import path from "node:path"

import { MEDIA_FOLDER } from "@/constants"
import { COMFY } from "@/constants/env"

const MIME_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".wav": "audio/wav"
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const toForwardSlashes = (value: string) => value.replaceAll("\\", "/")

export function mimeTypeOf(filePath: string) {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] ?? null
}

/**
 * The ComfyUI directory an asset's `path` is relative to.
 *
 * Every path built from it carries `turbopackIgnore`: it is only known at runtime, and the build's file
 * tracer, which can't follow it, would otherwise take in the whole project, reading every model file of the
 * engines beside it to hash it. A 10 GB chat model failed the build that way ("Insufficient system
 * resources", os error 1450).
 */
export function mediaRoot(root: Media.AssetRoot) {
  return root === "input" ? COMFY.inputDir : COMFY.outputDir
}

/**
 * Resolves an asset to its file on disk, or `null` when the stored path would leave its root. Paths are only
 * written by the app and the worker, so this guards against a corrupted row, not against user input.
 */
export function assetFilePath(asset: { root: Media.AssetRoot; path: string }) {
  if (asset.path.split("/").includes("..") || path.isAbsolute(asset.path)) return null

  const base = toForwardSlashes(
    path.resolve(/* turbopackIgnore: true */ mediaRoot(asset.root))
  )
  const resolved = toForwardSlashes(
    path.resolve(/* turbopackIgnore: true */ base, asset.path)
  )
  if (!resolved.toLowerCase().startsWith(`${base.toLowerCase()}/`)) return null

  return resolved
}

/**
 * The name ComfyUI's `LoadImage` node takes for an asset. Input files go by their relative path; a file in
 * the output directory needs the `[output]` annotation.
 */
export function comfyImageName(asset: { root: Media.AssetRoot; path: string }) {
  return asset.root === "output" ? `${asset.path} [output]` : asset.path
}

/**
 * The file name an asset is shown and downloaded under. ComfyUI names every job's files alike
 * (`image_00001_.png`), so the start of the job's folder goes in front to keep downloads apart.
 *
 * @example
 * assetFileName("frozen/f81426e0-704a-4f3a-8c62-f9d2731eb097/image_00001_.png") // "f81426e0-image_00001_.png"
 */
export function assetFileName(assetPath: string) {
  const parts = assetPath.split("/")
  const file = parts.at(-1) ?? assetPath
  const folder = parts.at(-2)

  return folder && folder !== MEDIA_FOLDER ? `${folder.slice(0, 8)}-${file}` : file
}

/**
 * Reads the pixel size from a PNG header.
 *
 * @param header - At least the first 24 bytes of the file
 * @returns The size, or `null` when the bytes aren't a PNG
 */
export function readPngSize(header: Uint8Array) {
  const bytes = Buffer.from(header.buffer, header.byteOffset, header.byteLength)
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return null

  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

/**
 * Reads how long a WAV file of 16-bit PCM plays, from its header and the size of its data.
 *
 * @param bytes - The whole file
 * @returns Its length in seconds, or `null` when the bytes aren't 16-bit PCM WAV
 */
export function readWavSeconds(bytes: Uint8Array) {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.length < 44) return null
  if (
    view.toString("ascii", 0, 4) !== "RIFF" ||
    view.toString("ascii", 8, 12) !== "WAVE"
  ) {
    return null
  }

  // Chunks follow the header, each a 4-letter id and a size; "fmt " says the format, "data" holds samples
  let offset = 12
  let byteRate = 0
  let isPcm16 = false
  while (offset + 8 <= view.length) {
    const id = view.toString("ascii", offset, offset + 4)
    const size = view.readUInt32LE(offset + 4)
    if (id === "fmt " && offset + 24 <= view.length) {
      isPcm16 =
        view.readUInt16LE(offset + 8) === 1 && view.readUInt16LE(offset + 22) === 16
      byteRate = view.readUInt32LE(offset + 16)
    } else if (id === "data") {
      return isPcm16 && byteRate > 0
        ? Math.min(size, view.length - offset - 8) / byteRate
        : null
    }
    offset += 8 + size + (size % 2)
  }
  return null
}

/**
 * `readPngSize` for a file on disk, reading only its header.
 */
export async function readPngFileSize(filePath: string) {
  const file = await fs.promises.open(/* turbopackIgnore: true */ filePath, "r")
  try {
    const header = Buffer.alloc(24)
    await file.read(header, 0, 24, 0)
    return readPngSize(header)
  } finally {
    await file.close()
  }
}

/**
 * Streams a file (or a byte range of it) as a web `ReadableStream`, and stops reading when the request is
 * aborted.
 */
export function readFileStream(
  filePath: string,
  signal: AbortSignal,
  range?: { start: number; end: number }
) {
  const file = fs.createReadStream(/* turbopackIgnore: true */ filePath, range)
  const chunks = file[Symbol.asyncIterator]()
  signal.addEventListener("abort", () => file.destroy())

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { value, done } = await chunks.next()
      if (done) controller.close()
      else controller.enqueue(value)
    },
    cancel() {
      file.destroy()
    }
  })
}

/**
 * Deletes the folder a job wrote its files into (`<output>/frozen/<jobId>`), with everything in it.
 *
 * @param jobId - A job id that passed the UUID check, so the folder can only belong to that job
 */
export function removeJobFolder(jobId: string) {
  return fs.promises.rm(
    path.join(/* turbopackIgnore: true */ mediaRoot("output"), MEDIA_FOLDER, jobId),
    {
      recursive: true,
      force: true
    }
  )
}
