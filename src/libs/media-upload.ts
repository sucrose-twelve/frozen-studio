import { randomUUID } from "node:crypto"
import fs from "node:fs"
import path from "node:path"

import type { AssetView } from "@/actions/jobs/read"
import {
  MEDIA_FOLDER,
  UPLOAD_MAX_BYTES,
  UPLOAD_MAX_SIDE,
  VOICE_REFERENCE_MAX_SECONDS
} from "@/constants"
import { db, schema } from "@/drizzle"

import { mediaRoot, readPngSize, readWavSeconds } from "./media"

/**
 * What an upload turned out to be, read from its header: a reference image, or a recording of a voice to
 * clone. `null` for anything else.
 */
function readUpload(bytes: Uint8Array) {
  const size = readPngSize(bytes)
  if (size) {
    return Math.max(size.width, size.height) > UPLOAD_MAX_SIDE
      ? null
      : { kind: "image" as const, extension: "png", mime: "image/png", ...size }
  }

  const seconds = readWavSeconds(bytes)
  // A little over the limit, for the rounding of the browser's cut
  if (seconds !== null && seconds > 0 && seconds <= VOICE_REFERENCE_MAX_SECONDS + 1) {
    return {
      kind: "audio" as const,
      extension: "wav",
      mime: "audio/wav",
      width: 0,
      height: 0
    }
  }
  return null
}

/**
 * Stores an upload as an asset: a PNG up to `UPLOAD_MAX_SIDE` a side, or a WAV recording up to
 * `VOICE_REFERENCE_MAX_SECONDS`. The header decides which, never a declared type. The file goes into
 * ComfyUI's input directory, where `LoadImage` reads an image by relative path, and the voice service a
 * recording.
 *
 * The browser re-encodes every upload to fit first (`prepareUpload`, `prepareRecording`); other callers
 * (the MCP endpoint) get a `message` saying what to send instead.
 *
 * @returns The new asset, or a `message` with the HTTP status that fits it
 */
export async function storeUpload(
  bytes: Uint8Array
): Promise<
  { ok: true; asset: AssetView } | { ok: false; message: string; status: number }
> {
  if (bytes.byteLength > UPLOAD_MAX_BYTES) {
    return { ok: false, message: "The file is too large", status: 413 }
  }

  const upload = readUpload(bytes)
  if (!upload) {
    return {
      ok: false,
      message: `Not a usable file: send a PNG up to ${UPLOAD_MAX_SIDE}px a side, or a WAV recording up to ${VOICE_REFERENCE_MAX_SECONDS} seconds`,
      status: 415
    }
  }

  const relativePath = `${MEDIA_FOLDER}/${randomUUID()}.${upload.extension}`
  const filePath = path.join(/* turbopackIgnore: true */ mediaRoot("input"), relativePath)
  await fs.promises.mkdir(path.dirname(/* turbopackIgnore: true */ filePath), {
    recursive: true
  })
  await fs.promises.writeFile(/* turbopackIgnore: true */ filePath, bytes)

  const [row] = await db
    .insert(schema.assets)
    .values({
      kind: upload.kind,
      role: "upload",
      root: "input",
      path: relativePath,
      mime: upload.mime,
      width: upload.width,
      height: upload.height,
      size: bytes.byteLength
    })
    .returning({ id: schema.assets.id })
  if (!row) return { ok: false, message: "The upload couldn't be saved", status: 500 }

  return {
    ok: true,
    asset: {
      id: row.id,
      kind: upload.kind,
      role: "upload",
      width: upload.width,
      height: upload.height,
      position: 0,
      isFavorite: false,
      name: path.basename(relativePath),
      url: `/api/media/${row.id}`
    }
  }
}
