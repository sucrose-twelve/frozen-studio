import type { AssetView } from "@/actions/jobs/read"
import type { UploadResponse } from "@/app/api/uploads/route"
import { UPLOAD_MAX_SIDE, VOICE_REFERENCE_MAX_SECONDS } from "@/constants"

/**
 * Re-encodes an image in the browser before it is uploaded: decoded whatever its format, scaled down to fit
 * `UPLOAD_MAX_SIDE`, and written as PNG. The server then only ever stores PNGs of a sane size.
 *
 * Browser only (`createImageBitmap`, canvas).
 *
 * @throws {Error} When the file isn't an image the browser can decode
 */
export async function prepareUpload(file: Blob) {
  const bitmap = await createImageBitmap(file).catch(() => null)
  if (!bitmap) throw new Error("That file isn't an image this browser can read")

  const scale = Math.min(1, UPLOAD_MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement("canvas")
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/png")
  )
  if (!blob) throw new Error("The image couldn't be prepared for upload")

  return blob
}

/**
 * Re-encodes a recording in the browser before it is uploaded: decoded whatever its format (WAV, MP3,
 * M4A, OGG, FLAC: what the browser can play), mixed down to one channel, cut to
 * `VOICE_REFERENCE_MAX_SECONDS`, and written as 16-bit WAV at its own sample rate. The voice models then
 * only ever read one kind of file.
 *
 * Browser only (`AudioContext`).
 *
 * @throws {Error} When the file isn't audio this browser can decode
 */
export async function prepareRecording(file: Blob) {
  const context = new AudioContext()
  const decoded = await context
    .decodeAudioData(await file.arrayBuffer())
    .catch(() => null)
    .finally(() => void context.close())
  if (!decoded) throw new Error("That file isn't a recording this browser can read")

  const length = Math.min(
    decoded.length,
    Math.round(decoded.sampleRate * VOICE_REFERENCE_MAX_SECONDS)
  )
  const mono = new Float32Array(length)
  for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
    const samples = decoded.getChannelData(channel)
    for (let index = 0; index < length; index++) {
      mono[index] += samples[index] / decoded.numberOfChannels
    }
  }

  // A 44-byte header, then the samples as little-endian 16-bit integers
  const buffer = new ArrayBuffer(44 + length * 2)
  const view = new DataView(buffer)
  const writeText = (offset: number, text: string) =>
    [...text].forEach((letter, index) =>
      view.setUint8(offset + index, letter.charCodeAt(0))
    )
  writeText(0, "RIFF")
  view.setUint32(4, 36 + length * 2, true)
  writeText(8, "WAVE")
  writeText(12, "fmt ")
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, decoded.sampleRate, true)
  view.setUint32(28, decoded.sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeText(36, "data")
  view.setUint32(40, length * 2, true)
  for (let index = 0; index < length; index++) {
    const sample = Math.max(-1, Math.min(1, mono[index]))
    view.setInt16(44 + index * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
  }

  return {
    blob: new Blob([buffer], { type: "audio/wav" }),
    isCut: decoded.length > length
  }
}

/**
 * Prepares a recording and stores it as an upload, for a voice job to clone.
 *
 * @returns The stored asset, and whether the recording was cut to `VOICE_REFERENCE_MAX_SECONDS`
 * @throws {Error} With the server's message when the upload is refused
 */
export async function uploadRecording(file: Blob) {
  const { blob, isCut } = await prepareRecording(file)
  const body = new FormData()
  body.append("file", blob, "recording.wav")

  const response = await fetch("/api/uploads", { method: "POST", body })
  const result = (await response.json().catch(() => null)) as UploadResponse | null
  if (!result?.ok) throw new Error(result?.message ?? "The upload failed")

  return { asset: result.asset, isCut }
}

/**
 * Prepares an image and stores it as a reference asset.
 *
 * @returns The stored asset
 * @throws {Error} With the server's message when the upload is refused
 */
export async function uploadReference(file: Blob): Promise<AssetView> {
  const body = new FormData()
  body.append("file", await prepareUpload(file), "reference.png")

  const response = await fetch("/api/uploads", { method: "POST", body })
  const result = (await response.json().catch(() => null)) as UploadResponse | null
  if (!result?.ok) throw new Error(result?.message ?? "The upload failed")

  return result.asset
}
