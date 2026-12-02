import { GraphBuilder, type BuiltGraph, type NodeRef } from "./builder"
import { outputPrefix, removeBackground } from "./shared"

/**
 * How many images one `BatchImagesNode` takes: ComfyUI refuses a 51st input.
 */
const BATCH_LIMIT = 50

/**
 * Joins images into one batch, in order: in batches of at most `BATCH_LIMIT`, and those batched again.
 */
function batchImages(builder: GraphBuilder, images: NodeRef[]): NodeRef {
  if (images.length === 1) return images[0]!

  const groups: NodeRef[] = []
  for (let start = 0; start < images.length; start += BATCH_LIMIT) {
    const group = images.slice(start, start + BATCH_LIMIT)
    groups.push(
      group.length === 1
        ? group[0]!
        : builder.add(
            "BatchImagesNode",
            Object.fromEntries(
              group.map((image, index) => [`images.image${index}`, image])
            ),
            "Reading the frames"
          )
    )
  }
  return groups.length === 1 ? groups[0]! : batchImages(builder, groups)
}

/**
 * The workflow that cuts an Animate job's frames out: every frame sd-cli made, loaded as it is, batched,
 * cut out with one background removal model, and saved as the job's frames (role `frame`) in order.
 *
 * The video itself keeps its background: H.264 has no alpha.
 *
 * @param frames - The frames as ComfyUI names them (`comfyImageName`), in order
 * @throws {Error} When no background removal model is installed
 */
export function buildFrameCutoutGraph(input: {
  jobId: string
  frames: string[]
  models: Engine.Models
}): BuiltGraph {
  const { jobId, frames, models } = input
  if (!models.cutout) {
    throw new Error("No background removal model is installed in the pod's ComfyUI")
  }

  const builder = new GraphBuilder()
  const loaded = frames.map((frame) => builder.add("LoadImage", { image: frame }))
  const batch = batchImages(builder, loaded)
  const cutout = removeBackground(
    builder,
    batch,
    models.cutout.model,
    "Removing the background of every frame"
  )
  const saved = builder.add(
    "SaveImage",
    { images: cutout, filename_prefix: outputPrefix(jobId, "frames/frame") },
    "Saving the frames"
  )
  builder.output(saved, "frame", "image")

  return builder.build()
}
