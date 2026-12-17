import fs from "node:fs"
import path from "node:path"

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { eq } from "drizzle-orm"
import { z } from "zod"

import { deleteAssets } from "@/actions/assets/delete"
import { updateFavorite } from "@/actions/assets/update"
import {
  assetViewColumns,
  readGallery,
  readJob,
  readVoiceGallery,
  toAssetView
} from "@/actions/jobs/read"
import { UPLOAD_MAX_BYTES } from "@/constants"
import { db, schema } from "@/drizzle"
import { assetFileName, assetFilePath } from "@/libs/media"
import { storeUpload } from "@/libs/media-upload"

import { errorResult, jsonResult, toClientAsset } from "../utils"

/**
 * The largest image `view_asset` sends inline. A result of the Image form is a few MB at most; this keeps
 * an odd huge file from filling the client's context.
 */
const MAX_VIEW_BYTES = 12 * 1024 * 1024

const assetIdInput = z.uuid().describe("An asset's id")

/**
 * An asset's row and its file on disk, or `null` when either is gone.
 */
async function findAssetFile(id: string) {
  const [asset] = await db
    .select({
      kind: schema.assets.kind,
      root: schema.assets.root,
      path: schema.assets.path,
      mime: schema.assets.mime
    })
    .from(schema.assets)
    .where(eq(schema.assets.id, id))
    .limit(1)
  if (!asset) return null

  const filePath = assetFilePath(asset)
  if (!filePath || !fs.existsSync(/* turbopackIgnore: true */ filePath)) return null

  return { ...asset, filePath }
}

/**
 * The tools that browse the gallery, look at and copy out results, upload references, and keep or delete
 * results.
 *
 * @param origin - Where the app answered this request, for the full URLs of results
 */
export function registerAssetTools(server: McpServer, origin: string) {
  server.registerTool(
    "list_gallery",
    {
      title: "Browse the gallery",
      description:
        'One page of finished results, newest first: "image", "video", "cutout" (transparent copies), or "audio" (voice jobs, one item per job with its lines).',
      inputSchema: {
        kind: z.enum(["image", "video", "cutout", "audio"]),
        favorites: z.boolean().optional().describe("Only favorites"),
        page: z.number().int().min(1).optional().describe("Default 1")
      },
      annotations: { readOnlyHint: true }
    },
    async (input) => {
      const page = input.page ?? 1
      const favorites = input.favorites ?? false

      // The readers return every page up to the one asked for (the gallery scrolls); a client wants one
      const pageOf = <T>(pagination: Pagination<T>) => ({
        page: pagination.currentPage,
        lastPage: pagination.lastPage,
        total: pagination.count,
        items: pagination.data.slice((pagination.currentPage - 1) * pagination.take)
      })

      if (input.kind === "audio") {
        const gallery = pageOf(await readVoiceGallery({ page, favorites }))
        return jsonResult({
          ...gallery,
          items: gallery.items.map((item) => ({
            ...item,
            createdAt: new Date(item.createdAt).toISOString()
          }))
        })
      }

      const gallery = pageOf(await readGallery({ page, kind: input.kind, favorites }))
      return jsonResult({
        ...gallery,
        items: gallery.items.map((item) => ({
          asset: toClientAsset(item.asset, origin),
          jobId: item.jobId,
          jobKind: item.jobKind,
          prompt: item.prompt
        }))
      })
    }
  )

  server.registerTool(
    "get_asset",
    {
      title: "Get an asset",
      description:
        "One asset by id: what it is (kind, role, size, file type), its URL, whether it is a favorite, whether its file is still on disk, and the job that made it with the settings it ran with and its reference images (null for an upload). Look at an image with view_asset; copy the file out with save_asset.",
      inputSchema: { id: assetIdInput },
      annotations: { readOnlyHint: true }
    },
    async (input) => {
      const [asset] = await db
        .select({
          ...assetViewColumns,
          root: schema.assets.root,
          mime: schema.assets.mime,
          size: schema.assets.size,
          createdAt: schema.assets.createdAt
        })
        .from(schema.assets)
        .where(eq(schema.assets.id, input.id))
        .limit(1)
      if (!asset) return errorResult("That asset doesn't exist.")

      const job = asset.jobId ? await readJob(asset.jobId) : null
      const filePath = assetFilePath(asset)

      return jsonResult({
        ...toClientAsset(toAssetView(asset), origin),
        mime: asset.mime,
        sizeBytes: asset.size,
        createdAt: asset.createdAt.toISOString(),
        hasFile: !!filePath && fs.existsSync(/* turbopackIgnore: true */ filePath),
        job: job && {
          id: job.id,
          kind: job.kind,
          status: job.status,
          prompt: job.prompt,
          params: job.params,
          // The reference images (or the recording a voice was cloned from), in the order the job used them
          references: job.inputs.map((reference) => toClientAsset(reference, origin))
        }
      })
    }
  )

  server.registerTool(
    "view_asset",
    {
      title: "Look at an image",
      description:
        "Sends an image asset (a result, cutout or upload) inline, to look at it. Audio and video can't be sent this way: use their URL, or save_asset.",
      inputSchema: { id: assetIdInput },
      annotations: { readOnlyHint: true }
    },
    async (input) => {
      const asset = await findAssetFile(input.id)
      if (!asset) return errorResult("That asset or its file is gone.")
      if (asset.kind !== "image") {
        return errorResult(
          `This is ${asset.kind}, not an image. Use save_asset to copy it out.`
        )
      }

      const stats = await fs.promises.stat(/* turbopackIgnore: true */ asset.filePath)
      if (stats.size > MAX_VIEW_BYTES) {
        return errorResult(
          "This image is too large to send inline. Use save_asset instead."
        )
      }

      const bytes = await fs.promises.readFile(/* turbopackIgnore: true */ asset.filePath)
      return {
        content: [{ type: "image", data: bytes.toString("base64"), mimeType: asset.mime }]
      }
    }
  )

  server.registerTool(
    "save_asset",
    {
      title: "Copy a result out",
      description:
        "Copies an asset's file to a path on this machine, for another project to use. The destination is an absolute path: an existing folder (the file keeps its name) or a new file's path. An existing file is never overwritten.",
      inputSchema: {
        id: assetIdInput,
        destination: z.string().describe("An absolute folder or file path")
      }
    },
    async (input) => {
      if (!path.isAbsolute(input.destination)) {
        return errorResult("The destination must be an absolute path.")
      }

      const asset = await findAssetFile(input.id)
      if (!asset) return errorResult("That asset or its file is gone.")

      const destination = path.resolve(/* turbopackIgnore: true */ input.destination)
      const isFolder = await fs.promises
        .stat(/* turbopackIgnore: true */ destination)
        .then((stats) => stats.isDirectory())
        .catch(() => false)
      const target = isFolder
        ? path.join(/* turbopackIgnore: true */ destination, assetFileName(asset.path))
        : destination

      await fs.promises.mkdir(path.dirname(/* turbopackIgnore: true */ target), {
        recursive: true
      })
      try {
        await fs.promises.copyFile(
          /* turbopackIgnore: true */ asset.filePath,
          /* turbopackIgnore: true */ target,
          fs.constants.COPYFILE_EXCL
        )
      } catch (error) {
        const code = error instanceof Error && "code" in error ? error.code : null
        return errorResult(
          code === "EEXIST"
            ? `${target} already exists. Pick another name.`
            : `The file couldn't be copied to ${target}.`
        )
      }

      return jsonResult({ ok: true, path: target })
    }
  )

  server.registerTool(
    "upload_file",
    {
      title: "Upload a reference",
      description:
        "Adds a file from this machine as an asset, to use as a reference: a PNG image (up to 2048 px a side) for create_image, cutout_images or upscale_images, or a WAV recording (up to 30 s) of a voice to clone for create_voice. Convert other formats first (e.g. with ffmpeg).",
      inputSchema: {
        path: z.string().describe("An absolute path to a .png or .wav file")
      }
    },
    async (input) => {
      if (!path.isAbsolute(input.path)) return errorResult("Give an absolute path.")

      const stats = await fs.promises
        .stat(/* turbopackIgnore: true */ input.path)
        .catch(() => null)
      if (!stats?.isFile()) return errorResult("There is no file at that path.")
      if (stats.size > UPLOAD_MAX_BYTES) return errorResult("The file is too large.")

      const bytes = await fs.promises.readFile(/* turbopackIgnore: true */ input.path)
      const result = await storeUpload(new Uint8Array(bytes))
      if (!result.ok) return errorResult(result.message)

      return jsonResult(toClientAsset(result.asset, origin))
    }
  )

  server.registerTool(
    "set_favorite",
    {
      title: "Mark a favorite",
      description: "Marks or unmarks a result as a favorite, the gallery's keep pile.",
      inputSchema: { id: assetIdInput, isFavorite: z.boolean() },
      annotations: { idempotentHint: true }
    },
    async (input) => {
      const result = await updateFavorite(input)
      return result.ok ? jsonResult({ ok: true }) : errorResult(result.message)
    }
  )

  server.registerTool(
    "delete_results",
    {
      title: "Delete results",
      description:
        "Deletes results (outputs or cutouts) with their files, as the gallery's delete does. An image takes its cutout with it, and a job whose last result goes is deleted too. This can't be undone.",
      inputSchema: { ids: z.array(assetIdInput).min(1).max(500) },
      annotations: { destructiveHint: true }
    },
    async (input) => {
      const result = await deleteAssets(input)
      if (!result.ok) return errorResult(result.message)

      return jsonResult({ deleted: result.deleted, failures: result.failures })
    }
  )
}
