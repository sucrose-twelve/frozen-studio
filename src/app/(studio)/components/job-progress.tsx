"use client"

import { Button, Chip, ProgressBar, toast } from "@heroui/react"
import { ChevronDown, ChevronUp, X } from "@keyline-icons/react"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"

import type { JobDetail } from "@/actions/jobs/read"
import { cancelJob } from "@/actions/jobs/update"
import { JOB_KIND_LABELS, PLACE_LABELS } from "@/constants"
import { useStore } from "@/hooks"
import { jobDetails } from "@/libs/job"
import { cls, formatElapsed } from "@/libs/utils"

import { DottedGlowBackground } from "./dotted-glow-background"

/**
 * The prompt, cut to three lines, with a button that opens it out in place when it runs longer. Opened, it
 * stops at `max-h-60` (about twelve lines) and scrolls inside: a prompt can run to 4,000 characters, and the
 * canvas centres this view and clips what overflows, so a taller one would push the heading and Cancel off
 * the screen.
 */
function PromptPreview({ prompt }: Readonly<{ prompt: string }>) {
  const textRef = useRef<HTMLParagraphElement>(null)
  const [isCut, setIsCut] = useState(false)
  const [isExpanded, setIsExpanded] = useState(false)

  const handleToggle = useCallback(() => setIsExpanded((value) => !value), [])

  // Whether the three lines hide anything, measured again when the width changes the wrapping. Only while
  // cut: opened, the text is as tall as it is, and the button has to stay to close it again
  useLayoutEffect(() => {
    const text = textRef.current
    if (!text || isExpanded) return

    const measure = () => setIsCut(text.scrollHeight > text.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(text)
    return () => observer.disconnect()
  }, [prompt, isExpanded])

  return (
    <div className='flex flex-col items-start gap-1.5'>
      <p
        ref={textRef}
        className={cls(
          "border-separator text-muted border-l-2 pl-3 text-sm whitespace-pre-line italic",
          isExpanded ? "max-h-60 overflow-y-auto pr-2" : "line-clamp-3"
        )}>
        {prompt}
      </p>
      {isCut ? (
        <Button variant='tertiary' size='sm' onPress={handleToggle}>
          {isExpanded ? (
            <ChevronUp size={15} strokeWidth={1.75} />
          ) : (
            <ChevronDown size={15} strokeWidth={1.75} />
          )}
          {isExpanded ? "Show less" : "Show more"}
        </Button>
      ) : null}
    </div>
  )
}

/**
 * The canvas while a job waits or runs: what it is and where it runs, its settings, what the engine is
 * doing, how far along, for how long, the prompt, and a way out. While it runs, dots pulse behind it
 * (`DottedGlowBackground`).
 *
 * @param progress - The latest progress event, or `null` before the first one
 */
export function JobProgress({
  job,
  status,
  progress
}: Readonly<{
  job: JobDetail
  status: Media.JobStatus
  progress: Engine.Progress | null
}>) {
  const isRunning = status === "running"
  // With a pod set up, which GPU the job is on: the two lanes run side by side
  const place = useStore((state) => state.jobs[job.id]?.brief?.place ?? null)
  // The server may have rendered this job before it started; time it from when it is first seen running
  const [startedAt, setStartedAt] = useState<number | null>(job.startedAt)
  const [now, setNow] = useState(() => Date.now())
  const [isCanceling, setIsCanceling] = useState(false)

  const details = useMemo(
    () => jobDetails(job.prompt, job.params).filter(Boolean),
    [job.prompt, job.params]
  )
  const hasSteps = !!progress && progress.max > 1
  const percentage = hasSteps ? Math.round((progress.value / progress.max) * 100) : 0
  const label =
    progress?.label ?? (isRunning ? "Starting" : "Waiting in line for the engine")

  const handleCancel = useCallback(async () => {
    setIsCanceling(true)
    const result = await cancelJob({ id: job.id })
    if (!result.ok) {
      toast.danger(result.message)
      setIsCanceling(false)
    }
  }, [job.id])

  useEffect(() => {
    if (isRunning && startedAt === null) setStartedAt(Date.now())
  }, [isRunning, startedAt])

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(timer)
  }, [])

  return (
    <div className='relative grid min-h-0 flex-1 place-items-center overflow-hidden p-6'>
      {isRunning ? <DottedGlowBackground /> : null}

      <div className='relative flex w-full max-w-md flex-col gap-4'>
        <div className='flex items-baseline justify-between gap-4'>
          <h2 className='text-lg font-semibold'>
            {[
              isRunning ? "Generating" : "Queued",
              JOB_KIND_LABELS[job.kind],
              place ? PLACE_LABELS[place] : null
            ]
              .filter(Boolean)
              .join(" · ")}
          </h2>
          <span
            // The clock is read once on the server and again in the browser, a moment later, so the two
            // can disagree by a second on a job that is already running. The next tick corrects it
            suppressHydrationWarning
            className='text-muted font-mono text-sm tabular-nums'>
            {startedAt ? formatElapsed(now - startedAt) : "0:00"}
          </span>
        </div>

        <div className='flex flex-wrap items-center gap-1.5'>
          {details.map((detail) => (
            <Chip key={detail} size='sm' variant='soft' className='font-mono text-[11px]'>
              {detail}
            </Chip>
          ))}
        </div>

        <ProgressBar
          aria-label='Progress'
          size='sm'
          value={percentage}
          isIndeterminate={!hasSteps}>
          <ProgressBar.Track>
            <ProgressBar.Fill />
          </ProgressBar.Track>
        </ProgressBar>

        <p className='text-muted text-sm'>
          {label}
          {hasSteps ? ` · ${progress.value} / ${progress.max}` : ""}
        </p>

        {job.prompt ? <PromptPreview prompt={job.prompt} /> : null}

        <div>
          <Button
            variant='tertiary'
            size='sm'
            isPending={isCanceling}
            onPress={handleCancel}>
            <X size={15} strokeWidth={2} />
            Cancel
          </Button>
        </div>
      </div>
    </div>
  )
}
