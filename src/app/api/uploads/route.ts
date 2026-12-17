import type { NextRequest } from "next/server"

import type { AssetView } from "@/actions/jobs/read"
import { UPLOAD_MAX_BYTES } from "@/constants"
import { storeUpload } from "@/libs/media-upload"

export type UploadResponse =
  { ok: true; asset: AssetView } | { ok: false; message: string }

function fail(message: string, status: number) {
  return Response.json({ ok: false, message } satisfies UploadResponse, { status })
}

/**
 * Stores an upload and returns its asset: a reference image, or a recording of a voice to clone.
 *
 * The browser re-encodes every upload first (`prepareUpload`, `prepareRecording`): an image to PNG, a
 * recording to 16-bit WAV, one channel, cut to `VOICE_REFERENCE_MAX_SECONDS`. `storeUpload` accepts those
 * two only, and checks the header itself instead of trusting the declared type.
 *
 * A Route Handler, not a Server Action: media never goes through actions.
 */
export async function POST(request: NextRequest) {
  const form = await request.formData().catch(() => null)
  const file = form?.get("file")
  if (!(file instanceof File)) return fail("No file was sent", 400)
  if (file.size > UPLOAD_MAX_BYTES) return fail("The file is too large", 413)

  const result = await storeUpload(new Uint8Array(await file.arrayBuffer()))
  if (!result.ok) {
    // The browser always sends one of the two, so the wording it would see stays as it was
    return fail(
      result.status === 415 ? "Not a usable image or recording" : result.message,
      result.status
    )
  }

  return Response.json({ ok: true, asset: result.asset } satisfies UploadResponse)
}
