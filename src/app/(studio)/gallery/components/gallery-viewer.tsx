"use client"

import { Chip, Modal } from "@heroui/react"
import { format } from "date-fns"
import Image from "next/image"
import { useRouter, useSearchParams } from "next/navigation"
import { useCallback, useMemo, useState } from "react"

import type { AssetView, JobDetail } from "@/actions/jobs/read"
import { JOB_KIND_LABELS } from "@/constants"
import { loraLabel, modelLabel } from "@/libs/image-model"
import { scriptLines } from "@/libs/job"
import { cls } from "@/libs/utils"

import { CopyText } from "../../components/copy-text"
import { ResultActions } from "../../components/result-actions"
import { VoiceClip } from "../../components/voice-clip"
import { resultFacts, voiceFacts } from "../../utils"
import { ImageSlider } from "./image-slider"

/**
 * The pictures to step through: the opened one's siblings of the same role, so a cutout opened from the
 * Cutout filter pages through cutouts, and a result through results.
 */
function slidesOf(job: JobDetail, assetId: string | null) {
  if (job.cutouts.some((asset) => asset.id === assetId)) return job.cutouts
  return job.outputs
}

/**
 * The settings of a job as chips.
 */
function FactChips({ facts }: Readonly<{ facts: string[] }>) {
  return (
    <div className='flex flex-wrap items-center gap-1.5'>
      {facts.map((fact) => (
        <Chip key={fact} size='sm' variant='soft' className='font-mono text-[11px]'>
          {fact}
        </Chip>
      ))}
    </div>
  )
}

/**
 * The right-hand side of the viewer: the job's kind and date over a heading, what made the result, and the
 * same actions as the studio's canvas at the foot.
 *
 * @param footer - The actions, pinned under the scrolling body
 */
function ViewerPanel({
  job,
  heading,
  footer,
  children
}: Readonly<{
  job: JobDetail
  heading: string
  footer: React.ReactNode
  children: React.ReactNode
}>) {
  return (
    <aside className='border-separator flex min-h-0 flex-col border-l'>
      <Modal.Header className='gap-1 p-5 pr-14'>
        <p className='text-muted text-xs tracking-wide uppercase'>
          {JOB_KIND_LABELS[job.kind]} · {format(job.createdAt, "d MMM yyyy, HH:mm")}
        </p>
        <Modal.Heading className='text-lg font-semibold'>{heading}</Modal.Heading>
      </Modal.Header>
      <Modal.CloseTrigger />

      <Modal.Body className='m-0 flex flex-col gap-4 px-5 pb-5 text-current'>
        {children}
      </Modal.Body>

      <div className='border-separator border-t p-4'>{footer}</div>
    </aside>
  )
}

/**
 * A picture result: its job's pictures of the same role in a slider, and beside them the settings, the
 * prompts and the references.
 */
function ImageView({
  job,
  slides,
  assetId
}: Readonly<{
  job: JobDetail
  slides: AssetView[]
  assetId: string | null
}>) {
  const [index, setIndex] = useState(() =>
    Math.max(
      0,
      slides.findIndex((asset) => asset.id === assetId)
    )
  )
  const asset = slides[index] ?? slides[0]

  const tags = useMemo(() => {
    if (!asset) return []

    const params = job.params
    const list: string[] = []
    if (params.kind === "image") {
      list.push(modelLabel(params.model))
      if (params.lora) list.push(loraLabel(params.lora.name))
    }

    return [...list, ...resultFacts(job, asset)]
  }, [job, asset])

  if (!asset) return null

  const negative = job.params.kind === "image" ? job.params.negative : ""

  return (
    <>
      <div className='min-h-0'>
        <ImageSlider
          images={slides}
          index={index}
          alt={job.prompt || "Result"}
          onIndexChange={setIndex}
        />
      </div>

      <ViewerPanel
        job={job}
        heading={slides.length > 1 ? `Image ${index + 1} of ${slides.length}` : "Result"}
        footer={<ResultActions key={asset.id} job={job} asset={asset} />}>
        <FactChips facts={tags} />

        {job.prompt ? <CopyText title='Prompt' text={job.prompt} /> : null}
        {negative ? <CopyText title='Negative prompt' text={negative} /> : null}

        {job.inputs.length > 0 ? (
          <section className='flex flex-col gap-2'>
            <h3 className='text-sm font-semibold'>
              {job.kind === "cutout" ? "Cut out from" : "References"}
            </h3>
            <ul className='flex flex-wrap gap-2'>
              {job.inputs.map((input) => (
                <li
                  key={input.id}
                  className='bg-surface-secondary size-16 overflow-hidden rounded-sm'>
                  <Image
                    src={input.url}
                    alt=''
                    width={input.width}
                    height={input.height}
                    sizes='64px'
                    quality={75}
                    className='size-full object-cover'
                  />
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </ViewerPanel>
    </>
  )
}

/**
 * A voice job: every clip with the line it speaks, a player and its own buttons, and beside them the model,
 * the voice, the description it was spoken from and the script.
 */
function VoiceView({ job }: Readonly<{ job: JobDetail }>) {
  const lines = useMemo(() => scriptLines(job.prompt), [job.prompt])
  const clips = job.outputs
  const params = job.params.kind === "voice" ? job.params : null
  // The recording the voice was cloned from, the job's one audio input
  const recording = job.inputs.find((input) => input.kind === "audio") ?? null
  const facts = useMemo(
    () => [...(params ? [params.model] : []), ...voiceFacts(job)],
    [job, params]
  )

  return (
    <>
      <ul className='use-dot-grid flex min-h-0 flex-col gap-3 overflow-y-auto p-4'>
        {clips.map((clip) => (
          <li key={clip.id}>
            <VoiceClip
              clip={clip}
              text={lines[clip.position] ?? ""}
              number={clip.position + 1}
            />
          </li>
        ))}
      </ul>

      <ViewerPanel
        job={job}
        heading={clips.length === 1 ? "1 clip" : `${clips.length} clips`}
        footer={<ResultActions job={job} />}>
        <FactChips facts={facts} />

        {recording ? (
          <section className='flex flex-col gap-2'>
            <h3 className='text-sm font-semibold'>Cloned from</h3>
            <audio
              controls
              preload='metadata'
              src={recording.url}
              className='h-9 w-full'
            />
          </section>
        ) : params?.description ? (
          <CopyText title='Voice description' text={params.description} />
        ) : null}
        {recording && params?.referenceText ? (
          <CopyText title='What the recording says' text={params.referenceText} />
        ) : null}
        <CopyText title='Script' text={job.prompt} />
      </ViewerPanel>
    </>
  )
}

/**
 * One result of the gallery opened in a dialog, laid out like the studio: the result on the left, and on
 * the right what made it, with the same actions as the studio's canvas. A picture opens its job's pictures
 * in a slider; a voice clip opens its whole job, every clip in a list.
 *
 * A tile's link opens it (`?asset=`), and the server renders it with that asset's job; the page gives it a
 * `key` per asset, so each one mounts open. Closing shuts the dialog at once and takes the param out of the
 * URL through the router, like the link put it in: the dialog has animated out by the time the page comes
 * back without it. (Dropping the param with nuqs left its value for `asset` stale, so the next link opened
 * nothing.)
 *
 * @param job - The job of the opened result, or `null` when nothing is open or it is gone
 * @param assetId - The result the server rendered `job` for
 */
export function GalleryViewer({
  job,
  assetId
}: Readonly<{
  job: JobDetail | null
  assetId: string | null
}>) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [isOpen, setIsOpen] = useState(true)
  const slides = useMemo(() => (job ? slidesOf(job, assetId) : []), [job, assetId])

  const handleOpenChange = useCallback(
    (isOpenNow: boolean) => {
      if (isOpenNow) return

      setIsOpen(false)
      const params = new URLSearchParams(searchParams)
      params.delete("asset")
      const search = params.toString()
      router.replace(search ? `/gallery?${search}` : "/gallery", { scroll: false })
    },
    [searchParams, router]
  )

  if (!job || slides.length === 0) return null

  const isVoice = job.kind === "voice"

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={handleOpenChange}>
      <Modal.Container className='w-full p-4'>
        <Modal.Dialog
          aria-label='Result'
          className={cls(
            "grid grid-rows-1 overflow-hidden p-0",
            isVoice
              ? "max-h-[calc(100svh-6rem)] min-h-[28rem] max-w-6xl grid-cols-[minmax(0,1fr)_26rem]"
              : "h-[calc(100svh-6rem)] max-w-[calc(var(--container-9xl)-2rem)] grid-cols-[minmax(0,1fr)_30rem]"
          )}>
          {isVoice ? (
            <VoiceView job={job} />
          ) : (
            <ImageView job={job} slides={slides} assetId={assetId} />
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
