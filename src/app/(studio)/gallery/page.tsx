import { Film, Images } from "@keyline-icons/react"
import { Star } from "@keyline-icons/react/fill"
import type { Metadata } from "next"
import Image from "next/image"
import NextLink from "next/link"
import { z } from "zod"

import {
  readAssetJob,
  readGallery,
  readVoiceGallery,
  type GalleryItem
} from "@/actions/jobs/read"
import { GALLERY_KINDS } from "@/constants"
import { cls } from "@/libs/utils"

import { DeleteAssetButton } from "../components/delete-asset-button"
import { aspectOf, isLastResultOf } from "../utils"
import { GalleryFilters } from "./components/gallery-filters"
import { GalleryLoader } from "./components/gallery-loader"
import { GalleryViewer } from "./components/gallery-viewer"
import { VoiceCard } from "./components/voice-card"
import { queryValidator, type QueryValidator } from "./validator.nuqs"

export const instant = false

export const metadata: Metadata = { title: "Gallery" }

/**
 * The gallery as it is, with one result open in the viewer: the filters and how far it has loaded stay, so
 * the list behind the dialog doesn't change.
 */
function viewerHref(query: QueryValidator, assetId: string) {
  const params = new URLSearchParams()
  if (query.page > 1) params.set("page", String(query.page))
  if (query.kind !== GALLERY_KINDS[0]) params.set("kind", query.kind)
  if (query.favorites) params.set("favorites", "true")
  params.set("asset", assetId)

  return `/gallery?${params.toString()}`
}

/**
 * One picture: a link that opens it in the viewer, with a button over its corner that deletes this picture
 * alone (`DeleteAssetButton`), not its whole job. The link replaces the history entry and keeps the scroll,
 * so closing the viewer is where it was. A picture whose job made more than one (of its role) shows how
 * many in its top-left corner: the viewer pages through them all.
 *
 * The tile is one item of a justified row (see `Gallery`): it starts `--row-height` tall at its own
 * aspect, and grows by its aspect too, so every tile of a row ends up the same height and the row fills
 * the width exactly.
 *
 * The button sits beside the link, not inside it: a button in a link is not valid, and its press would
 * follow the link. It shows on hover or keyboard focus, and always where there is no hover (touch).
 */
function GalleryTile({ item, href }: Readonly<{ item: GalleryItem; href: string }>) {
  const { asset } = item
  const aspect = aspectOf(asset)

  return (
    <li
      className='group relative'
      style={{ flexGrow: aspect, flexBasis: `calc(var(--row-height) * ${aspect})` }}>
      <NextLink
        href={href}
        replace
        scroll={false}
        prefetch={false}
        style={{ aspectRatio: aspect }}
        className={cls(
          "relative block w-full overflow-hidden rounded-sm",
          asset.role === "cutout" ? "use-checkerboard" : "bg-surface-secondary"
        )}>
        {asset.kind === "video" ? (
          <>
            {/* Only the metadata loads, and the fragment puts the first frame on screen */}
            <video
              src={`${asset.url}#t=0.1`}
              preload='metadata'
              muted
              playsInline
              aria-label={item.prompt || "Result"}
              className='size-full object-cover transition-[scale] duration-300 ease-in-out group-hover:scale-101'
            />
            <span className='bg-night/70 text-frost absolute bottom-2 left-2 grid size-7 place-items-center rounded-sm'>
              <Film size={14} strokeWidth={1.75} aria-hidden />
            </span>
          </>
        ) : (
          <Image
            src={asset.url}
            alt={item.prompt || "Result"}
            width={asset.width}
            height={asset.height}
            // A row grows past `--row-height` to fill the width, but rarely past 1.5 times it
            sizes={`${Math.ceil(aspect * 360)}px`}
            quality={75}
            className='size-full object-cover transition-[scale] duration-300 ease-in-out group-hover:scale-101'
          />
        )}

        {item.setSize > 1 ? (
          <span className='bg-night/70 text-frost absolute top-2 left-2 inline-flex h-7 items-center gap-1 rounded-sm px-2 text-xs font-medium tabular-nums'>
            <Images size={14} strokeWidth={1.75} aria-hidden />
            {item.setSize}
            <span className='sr-only'>images</span>
          </span>
        ) : null}

        {asset.isFavorite ? (
          <span className='bg-night/70 text-warning absolute top-2 right-2 grid size-7 place-items-center rounded-sm'>
            <Star size={14} />
          </span>
        ) : null}
      </NextLink>

      <div className='absolute right-2 bottom-2 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100'>
        <DeleteAssetButton
          asset={asset}
          isLastResult={isLastResultOf(asset, {
            outputs: item.setSize,
            results: item.jobResults
          })}
          className='bg-night/75 text-frost hover:bg-night rounded-sm'
        />
      </div>
    </li>
  )
}

/**
 * The finished results of one kind, newest first, loading the next page as the end comes into view.
 * Pictures are justified rows, and one opens in a viewer over the list (`?asset=`). Voice clips are
 * cards, one per job, since a job's clips are one script read in one voice: a card opens the viewer with
 * its first clip, and the viewer lists them all.
 *
 * The rows are plain flex wrapping, no measuring: each tile grows in proportion to its aspect, so a row's
 * tiles share one height and keep their shape at any width. The `::after` takes the free space of the last
 * row, which would otherwise stretch its few tiles to the full width.
 */
export default async function Gallery({ searchParams }: NextSearchParams) {
  const query = queryValidator.parse(await searchParams)
  const assetId = z.uuid().safeParse(query.asset).success ? query.asset : null

  const [results, viewed] = await Promise.all([
    query.kind === "audio"
      ? readVoiceGallery(query).then((page) => ({ kind: "voice" as const, page }))
      : readGallery({ ...query, kind: query.kind }).then((page) => ({
          kind: "image" as const,
          page
        })),
    assetId ? readAssetJob(assetId) : null
  ])
  const { page } = results
  const isVoice = results.kind === "voice"
  const noun = isVoice ? "job" : "result"

  return (
    <section className='max-w-9xl mx-auto flex w-full flex-col gap-6 px-5 py-8'>
      <header className='flex flex-wrap items-end justify-between gap-4'>
        <div>
          <h1 className='text-2xl font-semibold tracking-tight'>Gallery</h1>
          <p className='text-muted mt-1 text-sm'>
            {page.count === 1 ? `1 ${noun}` : `${page.count} ${noun}s`}.{" "}
            {isVoice
              ? "Open one to play its clips, reroll it or reuse its settings; hover one to delete it."
              : "Open one to reroll it, reuse its settings, or send it on; hover one to delete it."}
          </p>
        </div>
        <GalleryFilters />
      </header>

      {page.data.length === 0 ? (
        <div className='use-panel flex flex-col items-center gap-2 py-24 text-center'>
          <p className='text-lg font-semibold'>Nothing here</p>
          <p className='text-muted text-sm'>
            {query.favorites
              ? "No favorites of this kind yet."
              : "Results of this kind show up here as soon as a job finishes."}
          </p>
        </div>
      ) : results.kind === "voice" ? (
        <ul className='grid grid-cols-[repeat(auto-fill,minmax(22rem,1fr))] gap-3'>
          {results.page.data.map((item) => (
            <VoiceCard
              key={item.jobId}
              item={item}
              href={viewerHref(query, item.assetId)}
            />
          ))}
        </ul>
      ) : (
        <ul className='flex flex-wrap gap-1 [--row-height:20rem] after:grow-1000000'>
          {results.page.data.map((item) => (
            <GalleryTile
              key={item.asset.id}
              item={item}
              href={viewerHref(query, item.asset.id)}
            />
          ))}
        </ul>
      )}

      <GalleryLoader hasMore={page.nextPage !== null} />
      <GalleryViewer key={assetId ?? "none"} job={viewed} assetId={assetId} />
    </section>
  )
}
