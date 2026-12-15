"use client"

import { Spinner } from "@heroui/react"
import {
  AudioLines,
  CircleAlert,
  CircleSlash,
  Film,
  ImageArrowUp,
  ScanText,
  Scissors
} from "@keyline-icons/react"
import Image from "next/image"

import type { JobSummary } from "@/actions/jobs/read"
import { ACTIVE_JOB_STATUSES, JOB_KIND_LABELS, JOB_STATUS_LABELS } from "@/constants"
import { useStore } from "@/hooks"
import { cls } from "@/libs/utils"

import { useStudioQuery } from "../hooks/use-studio-query"
import { aspectOf } from "../utils"

function RecentJob({
  job,
  isCurrent,
  onSelect
}: Readonly<{
  job: JobSummary
  isCurrent: boolean
  onSelect: (id: string) => void
}>) {
  const liveStatus = useStore((state) => state.jobs[job.id]?.status)
  const status = liveStatus ?? job.status
  const isActive = ACTIVE_JOB_STATUSES.includes(status)
  // A job with a picture is as wide as the picture's shape at the strip's height; the rest are square
  const cover = job.cover
  const aspect = cover ? aspectOf(cover) : 1

  return (
    <li className='shrink-0'>
      <button
        type='button'
        aria-label={`${JOB_KIND_LABELS[job.kind]} job, ${JOB_STATUS_LABELS[status]}`}
        aria-current={isCurrent}
        onClick={() => onSelect(job.id)}
        style={{ aspectRatio: aspect }}
        className={cls(
          "bg-surface-secondary relative block h-16 overflow-hidden rounded-sm border-2 transition-colors",
          isCurrent ? "border-accent" : "hover:border-glacier border-transparent"
        )}>
        {cover ? (
          <Image
            src={cover.url}
            alt=''
            width={cover.width}
            height={cover.height}
            sizes={`${Math.ceil(aspect * 64)}px`}
            quality={75}
            className={cls("size-full object-cover", isActive && "opacity-40")}
          />
        ) : null}

        {isActive ? (
          <span className='absolute inset-0 grid place-items-center'>
            <Spinner size='sm' color='current' />
          </span>
        ) : status === "failed" ? (
          <span className='bg-night/60 text-danger absolute inset-0 grid place-items-center'>
            <CircleAlert size={20} strokeWidth={1.75} />
          </span>
        ) : status === "canceled" ? (
          <span className='bg-night/60 text-muted absolute inset-0 grid place-items-center'>
            <CircleSlash size={20} strokeWidth={1.75} />
          </span>
        ) : job.kind === "voice" ? (
          <span className='text-glacier absolute inset-0 grid place-items-center'>
            <AudioLines size={24} strokeWidth={1.5} />
          </span>
        ) : job.kind === "cutout" ? (
          <span className='bg-night/70 text-frost absolute right-1 bottom-1 grid size-5 place-items-center rounded-sm'>
            <Scissors size={11} strokeWidth={2} />
          </span>
        ) : job.kind === "upscale" ? (
          <span className='bg-night/70 text-frost absolute right-1 bottom-1 grid size-5 place-items-center rounded-sm'>
            <ImageArrowUp size={11} strokeWidth={2} />
          </span>
        ) : job.kind === "video" ? (
          // Its cover is the image it started on, if any; a video from text alone has none
          <span
            className={
              cover
                ? "bg-night/70 text-frost absolute right-1 bottom-1 grid size-5 place-items-center rounded-sm"
                : "text-glacier absolute inset-0 grid place-items-center"
            }>
            <Film size={cover ? 11 : 24} strokeWidth={cover ? 2 : 1.5} />
          </span>
        ) : job.kind === "caption" ? (
          <span className='bg-night/70 text-frost absolute right-1 bottom-1 grid size-5 place-items-center rounded-sm'>
            <ScanText size={11} strokeWidth={2} />
          </span>
        ) : null}
      </button>
    </li>
  )
}

/**
 * The newest jobs along the bottom of the canvas. Picking one puts it on the canvas; jobs still waiting or
 * running show a spinner, updated live.
 */
export function RecentStrip({
  jobs,
  currentId
}: Readonly<{
  jobs: JobSummary[]
  currentId: string | null
}>) {
  const { showJob } = useStudioQuery()

  if (jobs.length === 0) return null

  return (
    <div className='border-t-separator border-t px-3 py-2'>
      <ul className='flex min-w-0 flex-1 gap-x-1 overflow-x-auto py-0.5'>
        {jobs.map((job) => (
          <RecentJob
            key={job.id}
            job={job}
            isCurrent={job.id === currentId}
            onSelect={showJob}
          />
        ))}
      </ul>
    </div>
  )
}
