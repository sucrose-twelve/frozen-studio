"use client"

import { toast } from "@heroui/react"
import { ImageArrowUp, Scissors } from "@keyline-icons/react"
import { useCallback, useEffect, useState } from "react"

import { createJob } from "@/actions/jobs/create"
import type { AssetView } from "@/actions/jobs/read"
import {
  IMAGE_TOOL_LABELS,
  IMAGE_TOOLS,
  IMAGE_UPSCALE_LONG_SIDE,
  MAX_REFERENCES
} from "@/constants"
import { useEngine, useStore } from "@/hooks"
import { upscaleSize } from "@/libs/job"
import { modelLabel } from "@/libs/model-name"

import { useStudioQuery } from "../hooks/use-studio-query"
import { FieldRow, FormSection } from "./form-parts"
import { OptionGroup, type Option } from "./option-group"
import { ReferencePicker } from "./reference-picker"
import { SubmitBar } from "./submit-bar"

const TOOL_OPTIONS: Option<Media.ImageTool>[] = IMAGE_TOOLS.map((tool) => ({
  value: tool,
  label: IMAGE_TOOL_LABELS[tool]
}))

const ICON = { size: 18, strokeWidth: 1.75 } as const

/**
 * What each tool needs installed in ComfyUI, said when it is missing.
 */
const MISSING_MODEL_NOTES: Record<Media.ImageTool, string> = {
  cutout: "No background removal model is installed in ComfyUI.",
  upscale: "No upscale model is installed in ComfyUI's upscale_models folder."
}

/**
 * The Tools form: does one thing to each image added, one job per image. Remove background makes a
 * transparent copy; Upscale makes a larger one, `IMAGE_UPSCALE_LONG_SIDE` on its long side. Both run on this
 * PC. It has two fields, so it keeps its own state instead of a form library; the action validates the ids
 * again.
 */
export function ToolsForm({ isActive }: Readonly<{ isActive: boolean }>) {
  const engine = useEngine()
  const prefill = useStore((state) => state.prefill)
  const { showJob } = useStudioQuery()
  const [tool, setTool] = useState<Media.ImageTool>(IMAGE_TOOLS[0])
  const [references, setReferences] = useState<AssetView[]>([])
  const [isSubmitting, setIsSubmitting] = useState(false)

  const count = references.length
  const max = MAX_REFERENCES[tool]
  const model = engine?.models[tool]?.model ?? null
  const blocker = !engine
    ? "The worker is offline, so the installed models are unknown."
    : !engine.isComfyOnline
      ? "ComfyUI is offline. Start it to load its models."
      : !model
        ? MISSING_MODEL_NOTES[tool]
        : count === 0
          ? "Add at least one image."
          : count > max
            ? `${IMAGE_TOOL_LABELS[tool]} takes up to ${max} images at a time.`
            : null

  // One image says what it becomes; more are a job each
  const [first] = references
  const summary =
    count === 1 && first
      ? tool === "upscale"
        ? `${first.width} × ${first.height} → ${upscaleSize(first.width, first.height).join(" × ")}`
        : "1 image"
      : `${count} images, one job each`

  const handleSubmit = useCallback(
    async (event?: React.FormEvent) => {
      event?.preventDefault()
      if (blocker || isSubmitting) return

      setIsSubmitting(true)
      try {
        const result = await createJob({
          kind: tool,
          references: references.map((asset) => asset.id)
        })
        if (!result.ok) {
          toast.danger(result.message)
          return
        }

        setReferences([])
        void showJob(result.ids[0] ?? null)
      } finally {
        setIsSubmitting(false)
      }
    },
    [blocker, isSubmitting, tool, references, showJob]
  )

  // An image sent here from the canvas, or a cutout or upscale job's settings: its tool and its image
  useEffect(() => {
    if (prefill?.kind !== "cutout" && prefill?.kind !== "upscale") return

    setTool(prefill.kind)
    setReferences(prefill.references)
  }, [prefill])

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
      <FieldRow label='Tool'>
        <OptionGroup
          label='Tool'
          value={tool}
          options={TOOL_OPTIONS}
          onChange={setTool}
        />
      </FieldRow>

      <FormSection title='Images' note={`${count} / ${max}`}>
        <ReferencePicker
          value={references}
          onChange={setReferences}
          max={max}
          isActive={isActive}
          hint={
            tool === "cutout"
              ? "Drop, paste or pick the images to cut out"
              : "Drop, paste or pick the images to upscale"
          }
        />
        <p className='text-muted text-xs'>
          {tool === "cutout"
            ? "Each image comes back as a transparent PNG, cut out with BiRefNet. The original pixels are kept; only the background goes."
            : `Each image is redrawn at a larger size with ${model ? modelLabel(model) : "the upscale model"}, then fitted to ${IMAGE_UPSCALE_LONG_SIDE} px on its long side. A 16:9 image comes out as 1920 × 1080, and one within a few pixels of another aspect is trimmed to it exactly; any other keeps its shape. Transparent images stay transparent.`}
        </p>
      </FormSection>

      <SubmitBar
        summary={summary}
        blocker={blocker}
        label={IMAGE_TOOL_LABELS[tool]}
        icon={tool === "cutout" ? <Scissors {...ICON} /> : <ImageArrowUp {...ICON} />}
        isPending={isSubmitting}
      />
    </form>
  )
}
