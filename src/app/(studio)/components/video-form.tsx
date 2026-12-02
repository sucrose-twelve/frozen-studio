"use client"

import { Input, Label, NumberField, toast } from "@heroui/react"
import { zodResolver } from "@hookform/resolvers/zod"
import { FilmSparkles } from "@keyline-icons/react"
import { useCallback, useEffect, useMemo, useState } from "react"
import { Controller, useForm, useWatch } from "react-hook-form"

import { createJob } from "@/actions/jobs/create"
import type { AssetView } from "@/actions/jobs/read"
import { videoValidator, type VideoValidator } from "@/actions/jobs/validator.zod"
import {
  ASPECTS,
  MAX_REFERENCES,
  POD_ONLY_NOTES,
  VIDEO_RESOLUTIONS,
  VIDEO_SECONDS,
  VIDEO_SETTINGS
} from "@/constants"
import { useEngine, useStore } from "@/hooks"
import { modelLabel } from "@/libs/model-name"
import { aspectRatioOf, videoFrames, videoSize } from "@/libs/video-plan"

import { useDefaultModel } from "../hooks/use-default-model"
import { useStudioQuery } from "../hooks/use-studio-query"
import { parseSeed, podModelsNote, VIDEO_FORM_DEFAULTS } from "../utils"
import {
  FieldMessage,
  FieldRow,
  FormDivider,
  FormSection,
  SwitchField
} from "./form-parts"
import { ModelSelect } from "./model-select"
import { OptionGroup, type Option } from "./option-group"
import { PromptField } from "./prompt-field"
import { ReferencePicker } from "./reference-picker"
import { SubmitBar } from "./submit-bar"

const SECONDS_OPTIONS: Option<number>[] = VIDEO_SECONDS.map((seconds) => ({
  value: seconds,
  label: `${seconds}s`
}))

const RESOLUTION_OPTIONS: Option<Media.VideoResolution>[] = VIDEO_RESOLUTIONS.map(
  (resolution) => ({ value: resolution, label: `${resolution}p` })
)

const ASPECT_OPTIONS: Option<Media.Aspect>[] = ASPECTS.map((aspect) => ({
  value: aspect,
  label: aspect
}))

/**
 * Why the form can't be sent, or `null` when it can. Animate runs on the GPU pod only: its models are
 * there. A pod that is off is fine, since a job starts it; its models are the ones it had when last on.
 */
function findBlocker(engine: Engine.Status | null, models: readonly string[]) {
  if (!engine) return "The worker is offline, so the installed models are unknown."
  if (!engine.isPodMode) return POD_ONLY_NOTES.video

  return podModelsNote(engine, models.length > 0, "video")
}

/**
 * The Animate form: a video with sound on MiniMax-H3 from text alone, or starting on one image.
 */
export function VideoForm({ isActive }: Readonly<{ isActive: boolean }>) {
  const engine = useEngine()
  const prefill = useStore((state) => state.prefill)
  const { showJob } = useStudioQuery()
  const [references, setReferences] = useState<AssetView[]>([])

  const form = useForm<VideoValidator>({
    resolver: zodResolver(videoValidator),
    defaultValues: VIDEO_FORM_DEFAULTS
  })
  const { errors, isSubmitting } = form.formState
  const [
    model,
    seconds,
    resolution,
    aspect,
    isStaticCamera,
    hasSound,
    steps,
    seed,
    shouldSaveFrames,
    shouldRemoveBackground
  ] = useWatch({
    control: form.control,
    name: [
      "model",
      "seconds",
      "resolution",
      "aspect",
      "isStaticCamera",
      "hasSound",
      "steps",
      "seed",
      "shouldSaveFrames",
      "shouldRemoveBackground"
    ]
  })

  const podModels = engine?.podEngine?.models
  const installed = engine ? (podModels?.video ?? null) : undefined
  const models = useMemo(
    () => (installed === undefined ? undefined : (installed?.models ?? [])),
    [installed]
  )
  const modelOptions = useMemo(
    () => (models ?? []).map((name) => ({ id: name, label: modelLabel(name) })),
    [models]
  )
  const hasCutoutModel = !!podModels?.cutout
  const isTextToVideo = references.length === 0
  const blocker = findBlocker(engine, models ?? [])

  const summary = useMemo(() => {
    const frames = videoFrames(seconds)
    const first = references[0]
    const size = videoSize(
      resolution,
      first ? first.width / first.height : aspectRatioOf(aspect)
    )

    return `${size.width} × ${size.height} · ${(frames / VIDEO_SETTINGS.fps).toFixed(1)}s · ${frames} frames · ${VIDEO_SETTINGS.fps} fps · ${hasSound ? "with sound" : "silent"}`
  }, [seconds, resolution, aspect, references, hasSound])

  const handleModelChange = useCallback(
    (value: string) => form.setValue("model", value),
    [form]
  )
  const handleReferencesChange = useCallback(
    (assets: AssetView[]) => {
      setReferences(assets)
      form.setValue(
        "references",
        assets.map((asset) => asset.id)
      )
    },
    [form]
  )
  const handleSecondsChange = useCallback(
    (value: number) => form.setValue("seconds", value as VideoValidator["seconds"]),
    [form]
  )
  const handleResolutionChange = useCallback(
    (value: Media.VideoResolution) => form.setValue("resolution", value),
    [form]
  )
  const handleAspectChange = useCallback(
    (value: Media.Aspect) => form.setValue("aspect", value),
    [form]
  )
  const handleStaticCameraChange = useCallback(
    (isSelected: boolean) => form.setValue("isStaticCamera", isSelected),
    [form]
  )
  const handleSoundChange = useCallback(
    (isSelected: boolean) => form.setValue("hasSound", isSelected),
    [form]
  )
  const handleSaveFramesChange = useCallback(
    (isSelected: boolean) => form.setValue("shouldSaveFrames", isSelected),
    [form]
  )
  const handleRemoveBackgroundChange = useCallback(
    (isSelected: boolean) => form.setValue("shouldRemoveBackground", isSelected),
    [form]
  )
  // The field hands back nothing (or not a number) while it is being cleared
  const handleStepsChange = useCallback(
    (value: number | undefined) =>
      form.setValue(
        "steps",
        typeof value === "number" && Number.isFinite(value)
          ? Math.round(value)
          : VIDEO_SETTINGS.steps.initial
      ),
    [form]
  )
  const handleSeedChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) =>
      form.setValue("seed", parseSeed(event.target.value)),
    [form]
  )

  const handleSubmit = useMemo(
    () =>
      form.handleSubmit(async (values) => {
        const result = await createJob(values)
        if (!result.ok) {
          toast.danger(result.message)
          return
        }

        void showJob(result.ids[0] ?? null)
      }),
    [form, showJob]
  )

  useDefaultModel(models, model, handleModelChange)

  // A result sent here from the canvas: its settings, its image, or both
  useEffect(() => {
    if (prefill?.kind !== "video") return

    // A prompt sent over from a caption: only the text changes
    if (prefill.prompt) {
      form.setValue("prompt", prefill.prompt.positive, { shouldValidate: true })
      return
    }

    const params = prefill.source?.params
    if (prefill.source && params?.kind === "video") {
      form.reset({
        ...VIDEO_FORM_DEFAULTS,
        model: params.model,
        prompt: prefill.source.prompt,
        seconds: params.seconds as VideoValidator["seconds"],
        resolution: params.resolution,
        aspect: params.aspect,
        isStaticCamera: params.isStaticCamera,
        // A job from before there was a choice had sound
        hasSound: params.hasSound ?? true,
        steps: params.steps,
        seed: params.seed,
        shouldSaveFrames: params.shouldSaveFrames,
        shouldRemoveBackground: params.shouldRemoveBackground
      })
    }

    handleReferencesChange(prefill.references.slice(0, MAX_REFERENCES.video))
  }, [prefill, form, handleReferencesChange])

  useEffect(() => {
    if (!isActive) return

    const handleKeyDown = (event: KeyboardEvent) => {
      // Keys pressed in a dialog belong to it: the prompt's own has a copy that isn't in the form yet
      if (event.target instanceof Element && event.target.closest("[role='dialog']"))
        return
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !blocker) {
        void handleSubmit()
      }
    }

    document.addEventListener("keydown", handleKeyDown)
    return () => document.removeEventListener("keydown", handleKeyDown)
  }, [isActive, handleSubmit, blocker])

  return (
    <form onSubmit={handleSubmit} className='flex min-h-full flex-col gap-5'>
      <ModelSelect
        label='Video model'
        models={modelOptions}
        value={model}
        onChange={handleModelChange}
      />

      <FormSection title='Prompt'>
        <Controller
          control={form.control}
          name='prompt'
          render={({ field }) => (
            <PromptField
              label='Prompt'
              placeholder={
                isTextToVideo
                  ? "Describe the scene and what happens in it: subject, action, camera."
                  : "Describe the motion: what moves, how, and what the camera does."
              }
              {...field}
            />
          )}
        />
        <FieldMessage message={errors.prompt?.message} />
      </FormSection>

      <FormSection
        title='Image'
        note={`${references.length} / ${MAX_REFERENCES.video} · optional`}>
        <ReferencePicker
          value={references}
          onChange={handleReferencesChange}
          max={MAX_REFERENCES.video}
          isActive={isActive}
          hint='Drop, paste or pick the image to animate'
        />
        <p className='text-muted text-xs'>
          {isTextToVideo
            ? "Text to video: made from the prompt alone."
            : "Image to video: the image is the first frame."}
        </p>
      </FormSection>

      <FormSection title='Output'>
        <FieldRow label='Length'>
          <OptionGroup
            label='Length'
            value={seconds}
            options={SECONDS_OPTIONS}
            onChange={handleSecondsChange}
          />
        </FieldRow>
        <FieldRow label='Resolution'>
          <OptionGroup
            label='Resolution'
            value={resolution}
            options={RESOLUTION_OPTIONS}
            onChange={handleResolutionChange}
          />
        </FieldRow>
        <FieldRow label={isTextToVideo ? "Aspect" : "Aspect · follows the image"}>
          <OptionGroup
            label='Aspect'
            value={aspect}
            options={ASPECT_OPTIONS}
            onChange={handleAspectChange}
            isDisabled={!isTextToVideo}
          />
        </FieldRow>
      </FormSection>

      <div className='flex flex-col gap-3.5'>
        <SwitchField
          label='Static camera'
          description='Asks for a camera that does not move, so only the subject does.'
          isSelected={isStaticCamera}
          onChange={handleStaticCameraChange}
        />
        <SwitchField
          label='Sound'
          description={
            hasSound
              ? "The video gets the soundtrack the model makes with it."
              : "A silent video. The model still works out the sound, so it is only a few seconds faster."
          }
          isSelected={hasSound}
          onChange={handleSoundChange}
        />
        <SwitchField
          label='Save frames for a sprite sheet'
          description='Keeps every frame as a PNG next to the video.'
          isSelected={shouldSaveFrames}
          onChange={handleSaveFramesChange}
        />
        <SwitchField
          label='Cut out the frames'
          description={
            hasCutoutModel
              ? "Removes the background of each saved frame. The video keeps it."
              : "Needs a background removal model in the pod's ComfyUI."
          }
          isSelected={shouldRemoveBackground && shouldSaveFrames && hasCutoutModel}
          isDisabled={!shouldSaveFrames || !hasCutoutModel}
          onChange={handleRemoveBackgroundChange}
        />
      </div>

      <FormDivider />

      <FormSection title='Advanced'>
        <div className='grid grid-cols-2 gap-3'>
          <NumberField
            fullWidth
            variant='secondary'
            minValue={VIDEO_SETTINGS.steps.min}
            maxValue={VIDEO_SETTINGS.steps.max}
            step={1}
            value={steps}
            onChange={handleStepsChange}>
            <Label className='text-muted text-xs'>Steps</Label>
            <NumberField.Group>
              <NumberField.DecrementButton />
              <NumberField.Input />
              <NumberField.IncrementButton />
            </NumberField.Group>
          </NumberField>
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
        </div>
        <p className='text-muted text-xs'>
          {VIDEO_SETTINGS.steps.initial} is what the model&apos;s card recommends;{" "}
          {VIDEO_SETTINGS.steps.min} is enough for a rough look. The model is distilled
          and runs at CFG 1, so it takes no negative prompt.
        </p>
      </FormSection>

      <SubmitBar
        summary={summary}
        blocker={blocker}
        label='Animate'
        icon={<FilmSparkles size={18} strokeWidth={1.75} />}
        isPending={isSubmitting}
      />
    </form>
  )
}
