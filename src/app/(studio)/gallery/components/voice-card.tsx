import { Chip } from "@heroui/react"
import { AudioLines } from "@keyline-icons/react"
import { Star } from "@keyline-icons/react/fill"
import { format } from "date-fns"
import NextLink from "next/link"

import type { VoiceGalleryItem } from "@/actions/jobs/read"

import { DeleteJobButton } from "../../components/delete-job-button"

/**
 * How many lines of the script a card quotes before it says how many more there are.
 */
const PREVIEW_LINES = 3

/**
 * One voice job of the gallery as a card: when it was made, the start of its script, and the model, voice
 * and number of clips. The card is a link that opens the job in the viewer, where its clips are played;
 * like an image tile it replaces the history entry and keeps the scroll.
 *
 * The delete button sits beside the link, over its corner, and shows on hover or keyboard focus (see
 * `GalleryTile`). It deletes the whole job, as the card stands for all its clips.
 */
export function VoiceCard({
  item,
  href
}: Readonly<{ item: VoiceGalleryItem; href: string }>) {
  const preview = item.lines.slice(0, PREVIEW_LINES)
  const more = item.lines.length - preview.length

  return (
    <li className='group relative'>
      <NextLink
        href={href}
        replace
        scroll={false}
        prefetch={false}
        className='use-panel hover:bg-surface-secondary/60 flex h-full flex-col gap-3 p-4 transition-colors'>
        <div className='text-muted flex items-center gap-2.5 pr-10 text-xs'>
          <span className='bg-surface-secondary text-foreground grid size-8 shrink-0 place-items-center rounded-sm'>
            <AudioLines size={16} strokeWidth={1.75} aria-hidden />
          </span>
          {format(item.createdAt, "d MMM yyyy, HH:mm")}
        </div>

        <ul lang='ja' className='flex flex-col gap-1 text-sm leading-relaxed'>
          {preview.map((line, index) => (
            <li key={index} className='truncate' title={line}>
              {line}
            </li>
          ))}
          {more > 0 ? (
            <li className='text-muted text-xs' lang='en'>
              {more === 1 ? "1 more line" : `${more} more lines`}
            </li>
          ) : null}
        </ul>

        <div className='mt-auto flex flex-wrap items-center gap-1.5 pt-1'>
          {item.model ? (
            <Chip size='sm' variant='soft' className='font-mono text-[11px]'>
              {item.model}
            </Chip>
          ) : null}
          {item.voice ? (
            <Chip size='sm' variant='soft' className='font-mono text-[11px]'>
              {item.voice}
            </Chip>
          ) : null}
          <Chip size='sm' variant='soft' className='font-mono text-[11px]'>
            {item.clips === 1 ? "1 clip" : `${item.clips} clips`}
          </Chip>
          {item.favorites > 0 ? (
            <Chip size='sm' variant='soft' className='text-warning font-mono text-[11px]'>
              <Star size={11} aria-hidden />
              {item.favorites}
              <span className='sr-only'>favorites</span>
            </Chip>
          ) : null}
        </div>
      </NextLink>

      <div className='absolute top-4 right-4 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100'>
        <DeleteJobButton jobId={item.jobId} resultCount={item.clips} />
      </div>
    </li>
  )
}
