import {
  GraphBuilder,
  output,
  type BuiltGraph,
  type GraphReference,
  type NodeRef
} from "./builder"
import { outputPrefix } from "./shared"

/**
 * The workflow of an upscale job: one image in, the same picture at `params.width` × `params.height` out.
 *
 * - The model (4x-AnimeSharp and the like) redraws at a fixed factor, usually 4×, which overshoots the size
 *   asked for; Lanczos brings it down to that size, sharper than scaling up alone. The size is the image's
 *   own shape or an aspect close to it (`upscaleSize`), so `crop: "center"` trims at most a few percent
 *   from the edges.
 * - The image is loaded as it is, not flattened onto white like other references, and its transparency
 *   goes along: a cutout comes back a cutout. The alpha takes its own way around the model, scaled straight
 *   to the final size and joined back at the end. Through the model it came out of ComfyUI's 16-bit
 *   intermediate as 253 or 254 where it was 255, so an opaque image wasn't quite opaque. `LoadImage` gives
 *   the alpha as an inverted mask (a small empty one for an image without alpha), which
 *   `JoinImageWithAlpha` turns back.
 *
 * @throws {Error} When no upscale model is installed
 */
export function buildUpscaleGraph(input: {
  jobId: string
  reference: GraphReference
  params: Media.UpscaleParams
  models: Engine.Models
}): BuiltGraph {
  const { jobId, reference, params, models } = input
  if (!models.upscale) {
    throw new Error("No upscale model is installed in ComfyUI's upscale_models folder")
  }

  const builder = new GraphBuilder()
  const toSize = (image: NodeRef) =>
    builder.add("ImageScale", {
      image,
      upscale_method: "lanczos",
      width: params.width,
      height: params.height,
      crop: "center"
    })

  const loaded = builder.add(
    "LoadImage",
    { image: reference.imageName },
    "Reading the image"
  )
  const upscaler = builder.add("UpscaleModelLoader", {
    model_name: models.upscale.model
  })
  const enlarged = builder.add(
    "ImageUpscaleWithModel",
    { upscale_model: upscaler, image: loaded },
    "Upscaling"
  )

  const mask = builder.add("MaskToImage", { mask: output(loaded, 1) })
  const alpha = builder.add("ImageToMask", { image: toSize(mask), channel: "red" })
  const joined = builder.add("JoinImageWithAlpha", { image: toSize(enlarged), alpha })

  const saved = builder.add(
    "SaveImage",
    { images: joined, filename_prefix: outputPrefix(jobId, "upscale") },
    "Saving"
  )
  builder.output(saved, "output", "image")

  return builder.build()
}
