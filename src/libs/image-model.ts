import { IMAGE_FAMILIES, IMAGE_FAMILY_SAMPLING } from "@/constants"

/**
 * Which family an image model file belongs to. The file name is all there is to go by: MOSS-Image files
 * say "moss", and everything else the Image form lists is Qwen-Image 2.1.
 */
export function imageFamily(fileName: string): Media.ImageFamily {
  return /moss/i.test(fileName) ? "moss" : "qwen"
}

/**
 * Whether a model can take reference images, i.e. edit. The form (which hides its reference images
 * otherwise) and `createJob` both ask this.
 *
 * - Qwen-Image 2.1 edits by itself.
 * - MOSS-Image isn't offered it, though its edit LoRA works: the owner turned it off again on 2026-12-02,
 *   after its edits redrew a whole picture in its own flat style and lost the original's light and shading.
 *
 * @param installed - What the model's family has installed, which is where an edit LoRA shows up
 */
export function canEditImages(
  fileName: string,
  installed: Engine.ImageModels | undefined
) {
  if (imageFamily(fileName) === "moss") return false

  const { editing } = IMAGE_FAMILY_SAMPLING[imageFamily(fileName)]
  return editing === "built-in" || (editing === "lora" && !!installed?.editLora)
}

/**
 * The steps and guidance a form starts from for a family: those of a new image, or of an edit where the
 * family has its own for that.
 */
export function imageSamplingDefaults(family: Media.ImageFamily, isEdit: boolean) {
  const sampling = IMAGE_FAMILY_SAMPLING[family]
  const { steps, cfg } = (isEdit ? sampling.edit : undefined) ?? sampling

  return { steps, cfg }
}

/**
 * The text encoders a model can be paired with: its family's.
 */
export function textEncodersFor(installed: Engine.ImageModels | undefined) {
  return installed?.textEncoders ?? []
}

/**
 * Every image model that can run, across families, in the order the Image form lists them.
 *
 * @param image - `Engine.Models.image`, or nothing while the engine hasn't reported
 */
export function listImageModels(image: Engine.Models["image"] | undefined) {
  return IMAGE_FAMILIES.flatMap((family) => image?.[family]?.models ?? [])
}

/**
 * A readable name for a LoRA file. It is listed under its model, so the model's name in front and the
 * "ComfyUI" some releases end with say nothing: `MOSS-Image-Anime-LoRA-ComfyUI.safetensors` becomes
 * "Anime-LoRA".
 */
export function loraLabel(fileName: string) {
  const base = fileName.replace(/\.safetensors$/i, "")
  const short = base
    .replace(/^(?:moss|qwen)[-_]image[-_](?:2\.1[-_])?/i, "")
    .replace(/[-_]comfyui$/i, "")

  return short || base
}
