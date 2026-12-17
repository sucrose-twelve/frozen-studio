"use client"

import {
  Input,
  Label,
  ListBox,
  NumberField,
  Select,
  TextArea,
  toast
} from "@heroui/react"
import { zodResolver } from "@hookform/resolvers/zod"
import { ImageSparkles } from "@keyline-icons/react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Controller, useForm, useWatch } from "react-hook-form"

import { createJob } from "@/actions/jobs/create"
import type { AssetView } from "@/actions/jobs/read"
import { imageValidator, type ImageValidator } from "@/actions/jobs/validator.zod"
import {
  ASPECTS,
  IMAGE_COUNTS,
  IMAGE_FAMILIES,
  IMAGE_FAMILY_LABELS,
  IMAGE_FAMILY_SAMPLING,
  IMAGE_SAMPLER_LABELS,
  IMAGE_SAMPLERS,
  IMAGE_SIZES,
  IMAGE_TIER_LABELS,
  IMAGE_TIERS,
  LORA_STRENGTH,
  REDRAW_DENOISE
} from "@/constants"
import { useEngine, useStore } from "@/hooks"
import {
  canEditImages,
  imageFamily,
  imageSamplingDefaults,
  isRedrawFamily,
  listImageModels,
  loraLabel,
  maxReferences,
  textEncodersFor
} from "@/libs/image-model"
import { modelLabel } from "@/libs/model-name"
import { modelsOn } from "@/libs/place"

import { useDefaultModel } from "../hooks/use-default-model"
import { usePlace } from "../hooks/use-place"
import { useStudioQuery } from "../hooks/use-studio-query"
import { IMAGE_FORM_DEFAULTS, parseSeed, podModelsNote } from "../utils"
import {
  FieldMessage,
  FieldRow,
  FormDivider,
  FormSection,
  SwitchField
} from "./form-parts"
import { ModelSelect } from "./model-select"
import { OptionGroup, type Option } from "./option-group"
import { PlaceSwitch } from "./place-switch"
import { PromptField } from "./prompt-field"
import { ReferencePicker } from "./reference-picker"
import { SubmitBar } from "./submit-bar"

type AspectChoice = Media.Aspect | "auto"
type SamplerChoice = Media.ImageSampler | "auto"

const SAMPLER_OPTIONS: Option<SamplerChoice>[] = [
  { value: "auto", label: "Auto" },
  ...IMAGE_SAMPLERS.map((sampler) => ({
    value: sampler,
    label: IMAGE_SAMPLER_LABELS[sampler]
  }))
]

/**
 * The "no LoRA" choice of the LoRA list. A LoRA's own id is its file name, which always has an extension.
 */
const NO_LORA = "none"

const TIER_OPTIONS: Option<Media.ImageTier>[] = IMAGE_TIERS.map((tier) => ({
  value: tier,
  label: IMAGE_TIER_LABELS[tier]
}))

const COUNT_OPTIONS: Option<number>[] = IMAGE_COUNTS.map((count) => ({
  value: count,
  label: String(count)
}))

/**
 * The Image form: text to image, or an edit when reference images are added. Qwen-Image 2.1 does both;
 * Anima redraws one reference image instead of editing (`isRedrawFamily`), and MOSS-Image only draws new
 * images (`canEditImages`).
 */
export function ImageForm({ isActive }: Readonly<{ isActive: boolean }>) {
  const engine = useEngine()
  const prefill = useStore((state) => state.prefill)
  const { showJob } = useStudioQuery()
  const [references, setReferences] = useState<AssetView[]>([])
  // The same list, current at once: a change of model reads it before the state has caught up
  const referencesRef = useRef<AssetView[]>([])
  const [place, setPlace] = usePlace("image", !!engine?.isPodMode)

  const form = useForm<ImageValidator>({
    resolver: zodResolver(imageValidator),
    defaultValues: IMAGE_FORM_DEFAULTS
  })
  const { errors, isSubmitting } = form.formState
  const [
    model,
    textEncoder,
    aspect,
    tier,
    count,
    steps,
    cfg,
    sampler,
    lora,
    loraStrength,
    denoise,
    seed,
    shouldRemoveBackground
  ] = useWatch({
    control: form.control,
    name: [
      "model",
      "textEncoder",
      "aspect",
      "tier",
      "count",
      "steps",
      "cfg",
      "sampler",
      "lora",
      "loraStrength",
      "denoise",
      "seed",
      "shouldRemoveBackground"
    ]
  })

  // What the chosen side has: `undefined` while the worker hasn't reported, `null` when it has nothing
  const placeModels = engine ? modelsOn(engine, place) : undefined
  const installed = placeModels === undefined ? undefined : (placeModels?.image ?? null)
  const models = useMemo(
    () => (installed === undefined ? undefined : listImageModels(installed)),
    [installed]
  )
  const firstModel = models?.[0]
  // What the chosen model's family has: its text encoders, its LoRAs, and how it is sampled
  const family = imageFamily(model)
  const sampling = IMAGE_FAMILY_SAMPLING[family]
  const familyModels = installed?.[family]
  const textEncoders = useMemo(
    () => (familyModels ? textEncodersFor(familyModels) : undefined),
    [familyModels]
  )
  const loras = familyModels?.loras
  const canEdit = canEditImages(model, installed?.[family])
  const isRedraw = isRedrawFamily(family)
  const referenceLimit = maxReferences(family)
  const modelOptions = useMemo(
    () => (models ?? []).map((name) => ({ id: name, label: modelLabel(name) })),
    [models]
  )
  const textEncoderOptions = useMemo(
    () => (textEncoders ?? []).map((name) => ({ id: name, label: modelLabel(name) })),
    [textEncoders]
  )
  // Most models go with one text encoder, picked for them; the choice shows when more of their kind are
  // installed
  const hasTextEncoderChoice = textEncoderOptions.length > 1
  const qualityOptions = useMemo<Option<number>[]>(
    () =>
      sampling.qualities.map((quality) => ({
        value: quality.steps,
        label: quality.label
      })),
    [sampling]
  )
  const hasLoras = !!loras && loras.length > 0
  const hasCutoutModel = !!placeModels?.cutout
  const hasReferences = references.length > 0

  const aspectOptions = useMemo<Option<AspectChoice>[]>(
    () => [
      ...(hasReferences ? [{ value: "auto" as const, label: "Auto" }] : []),
      ...ASPECTS.map((value) => ({ value, label: value }))
    ],
    [hasReferences]
  )
  const sizeNote = aspect
    ? IMAGE_SIZES[aspect][tier].join(" × ")
    : "Follows the first reference"

  const isPresetQuality = sampling.qualities.some((quality) => quality.steps === steps)

  const blocker = !engine
    ? "The worker is offline, so the installed models are unknown."
    : place === "pod"
      ? (podModelsNote(engine, !!firstModel, "image") ??
        // A pod the worker rents is started by the job; one run by hand has to be up already
        (!engine.pod && !engine.podEngine?.isComfyOnline
          ? "The pod's ComfyUI is offline."
          : null))
      : !firstModel
        ? engine.isComfyOnline
          ? "No image model is installed on this PC."
          : "ComfyUI is offline. Start it to load its image models."
        : !engine.isComfyOnline
          ? "ComfyUI is offline, and this model runs on it."
          : null

  // Puts a family's own steps and guidance on screen: those of a new image, or of an edit
  const applySampling = useCallback(
    (nextFamily: Media.ImageFamily, isEdit: boolean) => {
      const defaults = imageSamplingDefaults(nextFamily, isEdit)
      form.setValue("steps", defaults.steps)
      form.setValue("cfg", defaults.cfg)
      form.setValue("sampler", null)
    },
    [form]
  )

  const handleReferencesChange = useCallback(
    (assets: AssetView[]) => {
      // A family whose edits are sampled differently changes its settings with the first reference, and
      // back with the last one gone
      const currentFamily = imageFamily(form.getValues("model"))
      const wasEdit = form.getValues("references").length > 0
      if (IMAGE_FAMILY_SAMPLING[currentFamily].edit && wasEdit !== assets.length > 0) {
        applySampling(currentFamily, assets.length > 0)
      }

      referencesRef.current = assets
      setReferences(assets)
      form.setValue(
        "references",
        assets.map((asset) => asset.id)
      )
      // "Auto" only means something with a reference to follow
      if (assets.length === 0 && form.getValues("aspect") === null) {
        form.setValue("aspect", IMAGE_FORM_DEFAULTS.aspect)
      }
    },
    [form, applySampling]
  )

  // A model that redraws starts from one picture: of several (picked for another model, or sent over from
  // results), the first stays
  const fitReferences = useCallback(
    (nextModel: string) => {
      const limit = maxReferences(imageFamily(nextModel))
      const current = referencesRef.current
      if (current.length <= limit) return

      handleReferencesChange(current.slice(0, limit))
      toast(`${modelLabel(nextModel)} redraws one image`, {
        description: "The first reference stayed; the others were removed."
      })
    },
    [handleReferencesChange]
  )

  // Another family is sampled differently, so its own settings replace the ones on screen; a LoRA only
  // fits the family it was made for
  const handleModelChange = useCallback(
    (value: string) => {
      const previous = form.getValues("model")
      const next = imageFamily(value)
      // With no model yet, the settings on screen are the default family's (IMAGE_FORM_DEFAULTS)
      if (next !== (previous ? imageFamily(previous) : IMAGE_FAMILIES[0])) {
        applySampling(next, form.getValues("references").length > 0)
        form.setValue("lora", null)
      }
      form.setValue("model", value)
      fitReferences(value)
    },
    [form, applySampling, fitReferences]
  )
  const handleTextEncoderChange = useCallback(
    (value: string) => form.setValue("textEncoder", value),
    [form]
  )
  const handleAspectChange = useCallback(
    (value: AspectChoice) =>
      form.setValue("aspect", value === "auto" ? null : value, { shouldValidate: true }),
    [form]
  )
  const handleTierChange = useCallback(
    (value: Media.ImageTier) => form.setValue("tier", value),
    [form]
  )
  const handleStepsChange = useCallback(
    (value: number) => form.setValue("steps", value),
    [form]
  )
  const handleCountChange = useCallback(
    (value: number) => form.setValue("count", value as ImageValidator["count"]),
    [form]
  )
  // The field hands back nothing (or not a number) while it is being cleared
  const handleStepsInput = useCallback(
    (value: number | undefined) =>
      form.setValue(
        "steps",
        typeof value === "number" && Number.isFinite(value)
          ? Math.round(value)
          : sampling.steps
      ),
    [form, sampling]
  )
  const handleCfgChange = useCallback(
    (value: number | undefined) => form.setValue("cfg", value ?? sampling.cfg),
    [form, sampling]
  )
  const handleLoraChange = useCallback(
    (key: unknown) => {
      if (typeof key === "string") form.setValue("lora", key === NO_LORA ? null : key)
    },
    [form]
  )
  const handleLoraStrengthChange = useCallback(
    (value: number | undefined) =>
      form.setValue(
        "loraStrength",
        typeof value === "number" && Number.isFinite(value)
          ? value
          : LORA_STRENGTH.initial
      ),
    [form]
  )
  const handleDenoiseChange = useCallback(
    (value: number | undefined) =>
      form.setValue(
        "denoise",
        typeof value === "number" && Number.isFinite(value)
          ? value
          : REDRAW_DENOISE.initial
      ),
    [form]
  )
  const handleSamplerChange = useCallback(
    (value: SamplerChoice) => form.setValue("sampler", value === "auto" ? null : value),
    [form]
  )
  const handleSeedChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) =>
      form.setValue("seed", parseSeed(event.target.value)),
    [form]
  )
  const handleRemoveBackgroundChange = useCallback(
    (isSelected: boolean) => form.setValue("shouldRemoveBackground", isSelected),
    [form]
  )

  const handleSubmit = useMemo(
    () =>
      form.handleSubmit(async (values) => {
        const result = await createJob({ ...values, place })
        if (!result.ok) {
          toast.danger(result.message)
          return
        }

        void showJob(result.ids[0] ?? null)
      }),
    [form, showJob, place]
  )

  useDefaultModel(models, model, handleModelChange)
  useDefaultModel(textEncoders, textEncoder, handleTextEncoderChange)

  // A model that only draws new images has no reference images: the section is hidden, and any that were
  // there (picked for another model, or sent over from a result) are taken out with a word why
  useEffect(() => {
    if (canEdit || !model || form.getValues("references").length === 0) return

    handleReferencesChange([])
    toast(`${modelLabel(model)} doesn't take reference images`, {
      description: "They were removed. Pick a Qwen-Image model to edit or mix images."
    })
  }, [canEdit, model, form, handleReferencesChange])

  // A LoRA that is gone (deleted since, or brought in by "Reuse settings" from an old job) is dropped
  useEffect(() => {
    if (lora && loras && !loras.includes(lora)) form.setValue("lora", null)
  }, [lora, loras, form])

  // A result sent here from the canvas: its settings, its images, or both
  useEffect(() => {
    if (prefill?.kind !== "image") return

    // Prompts sent over from a caption: only the text changes
    if (prefill.prompt) {
      form.setValue("prompt", prefill.prompt.positive, { shouldValidate: true })
      if (prefill.prompt.negative !== undefined) {
        form.setValue("negative", prefill.prompt.negative)
      }
      return
    }

    const params = prefill.source?.params
    if (prefill.source && params?.kind === "image") {
      // Where it ran, so its model is in the list; an old job ran on this PC
      setPlace(params.place ?? "local")
      form.reset({
        ...IMAGE_FORM_DEFAULTS,
        prompt: prefill.source.prompt,
        negative: params.negative,
        model: params.model,
        // An old job has none; the effect above then picks the first one installed
        textEncoder: params.textEncoder ?? "",
        aspect: params.aspect,
        tier: params.tier,
        count: params.count as ImageValidator["count"],
        steps: params.steps,
        cfg: params.cfg,
        sampler: params.sampler ?? null,
        lora: params.lora?.name ?? null,
        loraStrength: params.lora?.strength ?? LORA_STRENGTH.initial,
        denoise: params.denoise ?? REDRAW_DENOISE.initial,
        seed: params.seed,
        shouldRemoveBackground: params.shouldRemoveBackground
      })
    } else if (prefill.references.length > 0) {
      // An edit follows the size of what it edits, unless told otherwise
      form.setValue("aspect", null)
      // And, as when a reference is added by hand, starts from its family's edit settings
      const currentFamily = imageFamily(form.getValues("model"))
      if (
        IMAGE_FAMILY_SAMPLING[currentFamily].edit &&
        form.getValues("references").length === 0
      ) {
        applySampling(currentFamily, true)
      }
    }

    referencesRef.current = prefill.references
    setReferences(prefill.references)
    form.setValue(
      "references",
      prefill.references.map((asset) => asset.id)
    )
    fitReferences(form.getValues("model"))
  }, [prefill, form, applySampling, setPlace, fitReferences])

  useEffect(() => {
    if (!isActive) return

    const handleKeyDown = (event: KeyboardEvent) => {
      // Keys pressed in a dialog belong to it: the prompt's own has a copy that isn't in the form yet
      if (event.target instanceof Element && event.target.closest("[role='dialog']"))
        return
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) void handleSubmit()
    }

    document.addEventListener("keydown", handleKeyDown)
    return () => document.removeEventListener("keydown", handleKeyDown)
  }, [isActive, handleSubmit])

  return (
    <form onSubmit={handleSubmit} className='flex min-h-full flex-col gap-5'>
      <PlaceSwitch engine={engine} value={place} onChange={setPlace} />
      <ModelSelect
        label='Image model'
        models={modelOptions}
        value={model}
        onChange={handleModelChange}
      />
      {hasTextEncoderChoice ? (
        <ModelSelect
          title='Text encoder'
          label='Text encoder'
          models={textEncoderOptions}
          value={textEncoder}
          onChange={handleTextEncoderChange}
        />
      ) : null}

      <FormSection title='Prompt'>
        <Controller
          control={form.control}
          name='prompt'
          render={({ field }) => (
            <PromptField
              label='Prompt'
              placeholder={
                family === "anima"
                  ? hasReferences
                    ? "Tags for the whole picture, as for a new one: the image gives the pose and layout, the prompt the rest. An artist's style is @name."
                    : "Tags or plain words, quality first: “masterpiece, best quality, 1girl, black hair, pink sweater, arms crossed, white background”. An artist's style is @name."
                  : !hasReferences
                    ? "Describe the image in plain sentences: subject, setting, light, style."
                    : family === "moss"
                      ? "Say what each image is, then the change and what to keep: “Image 1 is the character, image 2 is the outfit. Show the character from image 1 wearing the outfit from image 2: (the outfit in words). Keep her face and hair.” Crop an outfit or pose out of a sheet first."
                      : "What to change, in plain sentences. Say what to keep, and which image is which: “Dress the woman in image 1 in the outfit from image 2. Keep her pose.”"
              }
              {...field}
            />
          )}
        />
        <FieldMessage message={errors.prompt?.message} />
      </FormSection>

      {canEdit ? (
        <FormSection
          title={isRedraw ? "Image to redraw" : "Reference images"}
          note={`${references.length} / ${referenceLimit} · optional`}>
          <ReferencePicker
            value={references}
            onChange={handleReferencesChange}
            max={referenceLimit}
            isOrdered={referenceLimit > 1}
            isActive={isActive}
            hint={
              isRedraw
                ? "Drop, paste or pick an image: its pose and layout are kept, and it is drawn over"
                : "Drop, paste or pick images to edit or to borrow from"
            }
          />
          {isRedraw && hasReferences ? (
            <>
              <NumberField
                fullWidth
                variant='secondary'
                minValue={REDRAW_DENOISE.min}
                maxValue={REDRAW_DENOISE.max}
                step={REDRAW_DENOISE.step}
                value={denoise}
                onChange={handleDenoiseChange}>
                <Label className='text-muted text-xs'>Redraw strength</Label>
                <NumberField.Group>
                  <NumberField.DecrementButton />
                  <NumberField.Input />
                  <NumberField.IncrementButton />
                </NumberField.Group>
              </NumberField>
              <p className='text-muted text-xs'>
                How much is drawn anew. Around {REDRAW_DENOISE.initial} keeps the pose and
                changes the line work; higher, and the picture starts to change. 1 ignores
                the image.
              </p>
            </>
          ) : null}
        </FormSection>
      ) : null}

      <FormSection title='Output' note={sizeNote}>
        <FieldRow
          label={isPresetQuality ? "Quality" : `Quality · custom, ${steps} steps`}>
          <OptionGroup
            label='Quality'
            value={steps}
            options={qualityOptions}
            onChange={handleStepsChange}
          />
        </FieldRow>
        <FieldRow label='Aspect'>
          <OptionGroup
            label='Aspect'
            value={aspect ?? "auto"}
            options={aspectOptions}
            onChange={handleAspectChange}
          />
          <FieldMessage message={errors.aspect?.message} />
        </FieldRow>
        <div className='grid grid-cols-[1fr_auto] gap-3'>
          <FieldRow label='Size'>
            <OptionGroup
              label='Size'
              value={tier}
              options={TIER_OPTIONS}
              onChange={handleTierChange}
              isDisabled={aspect === null}
            />
          </FieldRow>
          <FieldRow label='Images'>
            <OptionGroup
              label='Images'
              value={count}
              options={COUNT_OPTIONS}
              onChange={handleCountChange}
            />
          </FieldRow>
        </div>
      </FormSection>

      <SwitchField
        label='Also save a cutout'
        description={
          hasCutoutModel
            ? "A second copy with the background removed, as a transparent PNG."
            : "Needs a background removal model in ComfyUI."
        }
        isSelected={shouldRemoveBackground && hasCutoutModel}
        isDisabled={!hasCutoutModel}
        onChange={handleRemoveBackgroundChange}
      />

      <FormDivider />

      <FormSection title='Advanced'>
        <FieldRow label='Negative prompt'>
          <TextArea
            aria-label='Negative prompt'
            fullWidth
            rows={2}
            variant='secondary'
            className='max-h-64 min-h-28 resize-y'
            placeholder='What to avoid. Leave empty unless something keeps showing up.'
            {...form.register("negative")}
          />
        </FieldRow>
        <FieldRow label='Sampler'>
          <OptionGroup
            label='Sampler'
            value={sampler ?? "auto"}
            options={SAMPLER_OPTIONS}
            onChange={handleSamplerChange}
          />
          <p className='text-muted text-xs'>
            {sampling.samplers.create === sampling.samplers.edit
              ? `Auto uses ${IMAGE_SAMPLER_LABELS[sampling.samplers.create]}, the one ${IMAGE_FAMILY_LABELS[family]} is known to work with.`
              : `Auto uses ${IMAGE_SAMPLER_LABELS[sampling.samplers.create]} for a new image and ${IMAGE_SAMPLER_LABELS[sampling.samplers.edit]} for an edit, the two that are known to work.`}{" "}
            The others are there to experiment with.
          </p>
        </FieldRow>
        <div className='grid grid-cols-2 gap-3'>
          <NumberField
            fullWidth
            variant='secondary'
            minValue={1}
            maxValue={100}
            step={1}
            value={steps}
            onChange={handleStepsInput}>
            <Label className='text-muted text-xs'>Steps</Label>
            <NumberField.Group>
              <NumberField.DecrementButton />
              <NumberField.Input />
              <NumberField.IncrementButton />
            </NumberField.Group>
          </NumberField>
          <NumberField
            fullWidth
            variant='secondary'
            minValue={1}
            maxValue={15}
            step={0.5}
            value={cfg}
            onChange={handleCfgChange}>
            <Label className='text-muted text-xs'>Guidance (CFG)</Label>
            <NumberField.Group>
              <NumberField.DecrementButton />
              <NumberField.Input />
              <NumberField.IncrementButton />
            </NumberField.Group>
          </NumberField>
        </div>
        <p className='text-muted text-xs'>
          Quality picks {sampling.qualities.map((quality) => quality.steps).join(", ")}{" "}
          steps. Any number from 1 to 100 can be typed here instead.
        </p>
        <div className='grid grid-cols-[1fr_8rem] gap-3'>
          {/* Labelled the way the Strength field beside it is, so the two line up */}
          <Select
            fullWidth
            variant='secondary'
            isDisabled={!hasLoras}
            value={lora && loras?.includes(lora) ? lora : NO_LORA}
            onChange={handleLoraChange}>
            <Label className='text-muted text-xs'>LoRA</Label>
            <Select.Trigger>
              <Select.Value />
              <Select.Indicator />
            </Select.Trigger>
            <Select.Popover>
              <ListBox>
                <ListBox.Item id={NO_LORA} textValue='None'>
                  None
                  <ListBox.ItemIndicator />
                </ListBox.Item>
                {(loras ?? []).map((name) => (
                  <ListBox.Item key={name} id={name} textValue={loraLabel(name)}>
                    {loraLabel(name)}
                    <ListBox.ItemIndicator />
                  </ListBox.Item>
                ))}
              </ListBox>
            </Select.Popover>
          </Select>
          <NumberField
            fullWidth
            variant='secondary'
            minValue={LORA_STRENGTH.min}
            maxValue={LORA_STRENGTH.max}
            step={LORA_STRENGTH.step}
            isDisabled={!hasLoras || !lora}
            value={loraStrength}
            onChange={handleLoraStrengthChange}>
            <Label className='text-muted text-xs'>Strength</Label>
            <NumberField.Group>
              <NumberField.DecrementButton />
              <NumberField.Input />
              <NumberField.IncrementButton />
            </NumberField.Group>
          </NumberField>
        </div>
        <p className='text-muted text-xs'>
          {hasLoras
            ? "A LoRA changes what the model draws, or how. Most need their trigger word at the start of the prompt: see the LoRA's own page."
            : family === "anima"
              ? "No LoRA for Anima is installed. Anima LoRAs go in ComfyUI's loras/anima folder."
              : `No LoRA for ${IMAGE_FAMILY_LABELS[family]} is installed.`}
        </p>
        <FieldRow label='Seed'>
          <Input
            aria-label='Seed'
            fullWidth
            variant='secondary'
            inputMode='numeric'
            placeholder='Random'
            value={seed === null ? "" : String(seed)}
            onChange={handleSeedChange}
          />
        </FieldRow>
      </FormSection>

      <SubmitBar
        summary={`${steps} steps · CFG ${cfg}${isRedraw && hasReferences ? ` · redraw ${denoise}` : ""} · ${count} ${count === 1 ? "image" : "images"}`}
        blocker={blocker}
        label={
          hasReferences ? (isRedraw ? "Redraw image" : "Edit image") : "Generate image"
        }
        icon={<ImageSparkles size={18} strokeWidth={1.75} />}
        isPending={isSubmitting}
      />
    </form>
  )
}
