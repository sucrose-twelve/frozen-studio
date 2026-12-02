"use client"

import { Input, ListBox, Select, TextArea, toast } from "@heroui/react"
import { zodResolver } from "@hookform/resolvers/zod"
import { Mic } from "@keyline-icons/react"
import { useCallback, useEffect, useMemo, useState } from "react"
import { useForm, useWatch } from "react-hook-form"

import { createJob } from "@/actions/jobs/create"
import type { AssetView } from "@/actions/jobs/read"
import { voiceValidator, type VoiceValidator } from "@/actions/jobs/validator.zod"
import {
  VOICE_CUSTOM,
  VOICE_FAMILIES,
  VOICE_FAMILY_NOTES,
  VOICE_MAX_LINES,
  VOICE_PRESETS
} from "@/constants"
import { useEngine, useStore } from "@/hooks"
import { scriptLines } from "@/libs/job"
import { modelLabel } from "@/libs/model-name"
import { voiceCloning, voiceFamily, voiceLabel } from "@/libs/voice-model"

import { useDefaultModel } from "../hooks/use-default-model"
import { useStudioQuery } from "../hooks/use-studio-query"
import { parseSeed, VOICE_FORM_DEFAULTS } from "../utils"
import { FieldMessage, FieldRow, FormDivider, FormSection } from "./form-parts"
import { ModelSelect } from "./model-select"
import { RecordingPicker } from "./recording-picker"
import { SubmitBar } from "./submit-bar"

/**
 * The voice list: every preset, then "Custom" for a description written by hand.
 */
const VOICE_OPTIONS = [
  ...VOICE_PRESETS.map((preset) => ({ id: preset.id, label: preset.label })),
  { id: VOICE_CUSTOM, label: voiceLabel(VOICE_CUSTOM) }
]

/**
 * The Voice form: a script, spoken one clip per line by the chosen model.
 *
 * The voice isn't picked from a list of speakers. The model is told what the speaker sounds like, and
 * the presets are such descriptions; editing one makes it a custom voice. Or it is given a recording to
 * clone, with what is said in it: VoxCPM2 clones one when it is there, Qwen3-TTS Base needs one, and
 * VoiceDesign can't. The advice under them, and the languages a script can be in, change with the model's
 * family.
 */
export function VoiceForm({ isActive }: Readonly<{ isActive: boolean }>) {
  const engine = useEngine()
  const prefill = useStore((state) => state.prefill)
  const { showJob } = useStudioQuery()

  const form = useForm<VoiceValidator>({
    resolver: zodResolver(voiceValidator),
    defaultValues: VOICE_FORM_DEFAULTS
  })
  const { errors, isSubmitting } = form.formState
  const [model, prompt, voice, seed, reference] = useWatch({
    control: form.control,
    name: ["model", "prompt", "voice", "seed", "reference"]
  })
  // The recording as the picker plays it; the form holds its id
  const [recording, setRecording] = useState<AssetView | null>(null)

  const models = engine?.models.voice?.models
  const modelOptions = useMemo(
    () => (models ?? []).map((name) => ({ id: name, label: modelLabel(name) })),
    [models]
  )
  // With no model yet, the form shows the first family's notes
  const family = model ? voiceFamily(model) : VOICE_FAMILIES[0]
  const notes = VOICE_FAMILY_NOTES[family]
  const cloning = voiceCloning(family)
  // A recording sets the voice, and the description has nothing left to do
  const isCloning = cloning === "required" || (cloning === "optional" && !!reference)

  const lineCount = useMemo(() => scriptLines(prompt).length, [prompt])
  const blocker = !engine
    ? "The worker is offline, so the voice engine can't be checked."
    : !engine.models.voice
      ? "The voice engine isn't installed. The README says how to set it up."
      : null
  const summary =
    lineCount === 0
      ? "Every line of the script becomes its own clip."
      : `${lineCount} ${lineCount === 1 ? "clip" : "clips"} · ${isCloning ? "Cloned from the recording" : voiceLabel(voice)}`

  const handleModelChange = useCallback(
    (value: string) => form.setValue("model", value),
    [form]
  )
  // Typing in the description makes the voice the user's own, whichever preset it started from
  const handleDescriptionChange = useCallback(
    () => form.setValue("voice", VOICE_CUSTOM),
    [form]
  )
  const handleVoiceChange = useCallback(
    (key: unknown) => {
      if (key === VOICE_CUSTOM) {
        form.setValue("voice", VOICE_CUSTOM)
        return
      }

      const preset = VOICE_PRESETS.find((item) => item.id === key)
      if (!preset) return

      form.setValue("voice", preset.id)
      form.setValue("description", preset.description, { shouldValidate: true })
    },
    [form]
  )
  const handleRecordingChange = useCallback(
    (asset: AssetView | null) => {
      setRecording(asset)
      form.setValue("reference", asset?.id ?? null, { shouldValidate: true })
    },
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

  // "Reuse settings" on a voice result: its model, script, voice and seed
  useEffect(() => {
    const source = prefill?.kind === "voice" ? prefill.source : null
    if (source?.params.kind !== "voice") return

    // The job's recording is its one audio input
    const sourceRecording = source.inputs.find((asset) => asset.kind === "audio") ?? null
    setRecording(sourceRecording)
    form.reset({
      kind: "voice",
      model: source.params.model,
      prompt: source.prompt,
      voice: source.params.voice,
      description: source.params.description,
      seed: source.params.seed,
      reference: sourceRecording?.id ?? null,
      referenceText: source.params.referenceText ?? ""
    })
  }, [prefill, form])

  // A model that can't clone drops the recording, and says so
  useEffect(() => {
    if (cloning !== "none" || !reference) return

    handleRecordingChange(null)
    toast("This model can't clone a recording, so it was removed.")
  }, [cloning, reference, handleRecordingChange])

  useEffect(() => {
    if (!isActive) return

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) void handleSubmit()
    }

    document.addEventListener("keydown", handleKeyDown)
    return () => document.removeEventListener("keydown", handleKeyDown)
  }, [isActive, handleSubmit])

  return (
    <form onSubmit={handleSubmit} className='flex min-h-full flex-col gap-5'>
      <ModelSelect
        label='Voice model'
        models={modelOptions}
        value={model}
        onChange={handleModelChange}
      />

      <FormSection
        title='Script'
        note={`${lineCount} / ${VOICE_MAX_LINES} lines · ${notes.languages}`}>
        <TextArea
          aria-label='Script'
          lang='ja'
          fullWidth
          rows={7}
          variant='secondary'
          className='resize-y'
          placeholder={
            "One line of dialogue per row. Each row becomes its own clip.\n\nこんにちは、今日はどのようにお過ごしですか？"
          }
          {...form.register("prompt")}
        />
        <FieldMessage message={errors.prompt?.message} />
      </FormSection>

      <FormSection
        title='Recording'
        note={
          cloning === "required" ? "Needed" : cloning === "optional" ? "Optional" : ""
        }>
        <RecordingPicker
          value={recording}
          onChange={handleRecordingChange}
          isDisabled={cloning === "none"}
        />
        <FieldMessage message={errors.reference?.message} />
        <FieldRow label='What the recording says'>
          <TextArea
            aria-label='What the recording says'
            lang='ja'
            fullWidth
            rows={2}
            variant='secondary'
            className='resize-y'
            readOnly={cloning === "none"}
            placeholder='Its words exactly, in its language. Leave empty if unsure.'
            {...form.register("referenceText")}
          />
          <FieldMessage message={errors.referenceText?.message} />
        </FieldRow>
        <p className='text-muted text-xs'>{notes.reference}</p>
      </FormSection>

      <FormSection
        title='Voice'
        note={isCloning ? "Not used: the recording sets it" : undefined}>
        <Select
          aria-label='Voice'
          fullWidth
          variant='secondary'
          isDisabled={isCloning}
          value={voice}
          onChange={handleVoiceChange}>
          <Select.Trigger>
            <Select.Value />
            <Select.Indicator />
          </Select.Trigger>
          <Select.Popover>
            <ListBox>
              {VOICE_OPTIONS.map((option) => (
                <ListBox.Item key={option.id} id={option.id} textValue={option.label}>
                  {option.label}
                  <ListBox.ItemIndicator />
                </ListBox.Item>
              ))}
            </ListBox>
          </Select.Popover>
        </Select>
        <FieldRow label='Description'>
          <TextArea
            aria-label='Voice description'
            fullWidth
            rows={4}
            variant='secondary'
            className={isCloning ? "resize-y opacity-50" : "resize-y"}
            // Read-only rather than disabled: a disabled field drops out of the form's values
            readOnly={isCloning}
            placeholder={notes.placeholder}
            // Registered on every render like the other fields: a reset drops the fields react-hook-form
            // knows, and only a fresh `register` hands this one back to it
            {...form.register("description", { onChange: handleDescriptionChange })}
          />
          <FieldMessage message={errors.description?.message} />
        </FieldRow>
        <p className='text-muted text-xs'>{notes.hint}</p>
      </FormSection>

      <FormDivider />

      <FormSection title='Advanced'>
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
        <p className='text-muted text-xs'>
          Every line of a job is spoken with the same seed. Reuse a seed with the same
          description to stay close to a voice you liked.
        </p>
      </FormSection>

      <SubmitBar
        summary={summary}
        blocker={blocker}
        label='Generate voice'
        icon={<Mic size={18} strokeWidth={1.75} />}
        isPending={isSubmitting}
      />
    </form>
  )
}
