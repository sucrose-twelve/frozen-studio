"use client"

import { FilmSparkles, ImageSparkles, Mic, PencilRuler2 } from "@keyline-icons/react"
import { useCallback, useEffect } from "react"

import { JOB_KIND_LABELS } from "@/constants"
import { useStore } from "@/hooks"
import { isPausedKind, studioModeOf } from "@/libs/job"

import { useStudioQuery } from "../hooks/use-studio-query"
import { ImageForm } from "./image-form"
import { KindSwitch, type KindItem } from "./kind-switch"
import { ToolsForm } from "./tools-form"
import { VideoForm } from "./video-form"
import { VoiceForm } from "./voice-form"

/**
 * The modes that make something new, which the switch shows by name.
 */
const MAKER_MODES: KindItem<Media.StudioMode>[] = [
  { id: "image", label: JOB_KIND_LABELS.image, Icon: ImageSparkles },
  {
    id: "video",
    label: JOB_KIND_LABELS.video,
    Icon: FilmSparkles,
    isDisabled: isPausedKind("video")
  },
  { id: "voice", label: JOB_KIND_LABELS.voice, Icon: Mic }
]

/**
 * The form that works on images that already exist (remove the background, upscale), shown as an icon.
 */
const TOOLS_MODE: KindItem<Media.StudioMode> = {
  id: "tools",
  label: "Tools",
  Icon: PencilRuler2
}

/**
 * The left panel: the mode switch and the four forms.
 *
 * All of them stay mounted and only the chosen one shows, so switching modes never loses what was typed in
 * the others. A prefill request from the canvas brings its form forward; one for the Caption form is that
 * page's to answer.
 */
export function StudioForms() {
  const { query, setMode } = useStudioQuery()
  const prefill = useStore((state) => state.prefill)
  // A paused mode can still be asked for by its URL (an old link, a video job's page): the Image form
  // shows instead
  const mode = query.mode === "video" && isPausedKind("video") ? "image" : query.mode

  const handleModeChange = useCallback(
    (next: Media.StudioMode) => void setMode(next),
    [setMode]
  )

  useEffect(() => {
    const next = prefill ? studioModeOf(prefill.kind) : null
    if (prefill && next && !isPausedKind(prefill.kind)) void setMode(next)
  }, [prefill, setMode])

  return (
    <aside className='bg-surface border-l-separator flex min-w-120 flex-col overflow-hidden border-l'>
      <div className='border-separator border-b'>
        <KindSwitch
          label='Mode'
          items={MAKER_MODES}
          tool={TOOLS_MODE}
          value={mode}
          onChange={handleModeChange}
        />
      </div>

      <div className='flex-1 overflow-x-hidden overflow-y-auto px-4 pt-4'>
        <div hidden={mode !== "image"} className='h-full'>
          <ImageForm isActive={mode === "image"} />
        </div>
        <div hidden={mode !== "video"} className='h-full'>
          <VideoForm isActive={mode === "video"} />
        </div>
        <div hidden={mode !== "tools"} className='h-full'>
          <ToolsForm isActive={mode === "tools"} />
        </div>
        <div hidden={mode !== "voice"} className='h-full'>
          <VoiceForm isActive={mode === "voice"} />
        </div>
      </div>
    </aside>
  )
}
