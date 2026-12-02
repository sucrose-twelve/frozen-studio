"use client"

import { Button, Chip } from "@heroui/react"
import { ImageSparkles, SlidersHorizontal } from "@keyline-icons/react"
import { useCallback, useMemo } from "react"

import type { JobDetail } from "@/actions/jobs/read"
import { CAPTION_MODE_LABELS, CAPTION_STYLE_LABELS, PLACE_LABELS } from "@/constants"
import { modelLabel } from "@/libs/model-name"
import { formatElapsed } from "@/libs/utils"

import { usePrefill } from "../hooks/use-prefill"
import { CopyText } from "./copy-text"
import { DeleteJobButton } from "./delete-job-button"

const ICON = { size: 15, strokeWidth: 1.75 } as const

/**
 * The canvas for a finished caption job: the image beside what the model wrote about it, each piece with
 * its own copy button, and the text one press away from the Image form.
 *
 * A "prompts" job shows its description and both prompts. An "answer" job shows the prompt it was given
 * and the model's reply, which is what goes to the Image form: asking for a prompt is one use of it.
 */
export function CaptionResult({ job }: Readonly<{ job: JobDetail }>) {
  const requestPrefill = usePrefill()
  const caption = job.result
  const [image] = job.inputs
  const isAnswer = job.params.kind === "caption" && job.params.mode === "answer"

  const facts = useMemo(() => {
    const list: string[] = []
    if (job.params.kind === "caption") {
      list.push(
        modelLabel(job.params.model),
        isAnswer ? CAPTION_MODE_LABELS.answer : CAPTION_STYLE_LABELS[job.params.style]
      )
      if (job.params.place === "pod") list.push(PLACE_LABELS.pod)
    }
    if (job.startedAt && job.finishedAt) {
      list.push(formatElapsed(job.finishedAt - job.startedAt))
    }

    return list
  }, [job, isAnswer])

  const handleUseForImage = useCallback(() => {
    if (!caption) return

    requestPrefill({
      kind: "image",
      references: [],
      source: null,
      // An answer has no negative prompt, and leaves the form's own alone
      prompt: isAnswer
        ? { positive: caption.description }
        : { positive: caption.positive, negative: caption.negative }
    })
  }, [caption, isAnswer, requestPrefill])
  const handleReuse = useCallback(
    () => requestPrefill({ kind: "caption", references: job.inputs, source: job }),
    [job, requestPrefill]
  )

  if (!caption) {
    return (
      <div className='text-muted grid min-h-0 flex-1 place-items-center p-6 text-sm'>
        This job finished without a description to show.
      </div>
    )
  }

  return (
    <div className='flex min-h-0 flex-1 flex-col'>
      <div className='use-dot-grid grid min-h-56 flex-1 grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-4 overflow-y-auto p-4'>
        {image ? (
          <div className='flex items-start justify-center'>
            {/* The canvas shows the file itself, at full quality, as it does for a result */}
            <img
              src={image.url}
              alt='The image that was described'
              width={image.width}
              height={image.height}
              className='h-auto max-h-[60vh] w-auto max-w-full rounded-sm object-contain shadow-2xl shadow-black/40'
            />
          </div>
        ) : null}

        <div className='flex min-w-0 flex-col gap-3'>
          {job.prompt ? (
            <p className='border-separator text-muted border-l-2 pl-3 text-sm italic'>
              {job.prompt}
            </p>
          ) : null}
          <CopyText
            title={isAnswer ? "Answer" : "Description"}
            text={caption.description}
          />
          {caption.positive ? (
            <CopyText title='Positive prompt' text={caption.positive} />
          ) : null}
          {caption.negative ? (
            <CopyText
              title='Negative prompt'
              note="The model's advice for this kind of image; it can't be read off the image itself."
              text={caption.negative}
            />
          ) : null}
        </div>
      </div>

      <div className='border-separator flex flex-col gap-3 border-t p-4'>
        <div className='flex flex-wrap items-center gap-1.5'>
          {facts.map((fact) => (
            <Chip key={fact} size='sm' variant='soft' className='font-mono text-[11px]'>
              {fact}
            </Chip>
          ))}
        </div>

        <div className='flex flex-wrap items-center gap-2'>
          {isAnswer || caption.positive ? (
            <Button variant='secondary' size='sm' onPress={handleUseForImage}>
              <ImageSparkles {...ICON} />
              Use for an image
            </Button>
          ) : null}
          <Button variant='secondary' size='sm' onPress={handleReuse}>
            <SlidersHorizontal {...ICON} />
            Reuse settings
          </Button>

          <div className='ml-auto flex items-center gap-2'>
            <DeleteJobButton jobId={job.id} />
          </div>
        </div>
      </div>
    </div>
  )
}
