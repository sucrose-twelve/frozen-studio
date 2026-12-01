import { randomUUID } from "node:crypto"
import fs from "node:fs"
import path from "node:path"

import type { NextRequest } from "next/server"

import type { AssetView } from "@/actions/jobs/read"
import {
  MEDIA_FOLDER,
  UPLOAD_MAX_BYTES,
  UPLOAD_MAX_SIDE,
  VOICE_REFERENCE_MAX_SECONDS
} from "@/constants"
import { db, schema } from "@/drizzle"
import { mediaRoot, readPngSize, readWavSeconds } from "@/libs/media"

export type UploadResponse =
  { ok: true; asset: AssetView } | { ok: false; message: string }

function fail(message: string, status: number) {
  return Response.json({ ok: false, message } satisfies UploadResponse, { status })
}

/**
 * What an upload turned out to be, read from its header: a reference image, or a recording of a voice to
 * clone.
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
 * Stores an upload and returns its asset: a reference image, or a recording of a voice to clone.
 *
 * The browser re-encodes every upload first (`prepareUpload`, `prepareRecording`): an image to PNG, a
 * recording to 16-bit WAV, one channel, cut to `VOICE_REFERENCE_MAX_SECONDS`. So this accepts those two
 * only, and checks the header itself instead of trusting the declared type. The file goes into the input
 * directory of ComfyUI, where `LoadImage` reads an image by relative path, and the voice service a
 * recording.
 *
 * A Route Handler, not a Server Action: media never goes through actions.
 */
export async function POST(request: NextRequest) {
  const form = await request.formData().catch(() => null)
  const file = form?.get("file")
  if (!(file instanceof File)) return fail("No file was sent", 400)
  if (file.size > UPLOAD_MAX_BYTES) return fail("The file is too large", 413)

  const bytes = new Uint8Array(await file.arrayBuffer())
  const upload = readUpload(bytes)
  if (!upload) return fail("Not a usable image or recording", 415)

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

  const asset: AssetView = {
    id: row!.id,
    kind: upload.kind,
    role: "upload",
    width: upload.width,
    height: upload.height,
    position: 0,
    isFavorite: false,
    name: path.basename(relativePath),
    url: `/api/media/${row!.id}`
  }
  return Response.json({ ok: true, asset } satisfies UploadResponse)
}
