import type { Metadata } from "next"
import { z } from "zod"

import { readAssetJob, readGallery, readVoiceGallery } from "@/actions/jobs/read"
import { GALLERY_KINDS } from "@/constants"
import { GalleryStoreProvider } from "@/stores/gallery"

import { GalleryFilters } from "./components/gallery-filters"
import { GalleryLoader } from "./components/gallery-loader"
import { GallerySelectionBar } from "./components/gallery-selection-bar"
import { GalleryTile } from "./components/gallery-tile"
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
 * The finished results of one kind, newest first, loading the next page as the end comes into view.
 * Pictures are justified rows, and one opens in a viewer over the list (`?asset=`). Voice clips are
 * cards, one per job, since a job's clips are one script read in one voice: a card opens the viewer with
 * its first clip, and the viewer lists them all.
 *
 * Pictures can be ticked and deleted together (`GallerySelectionBar`); what is ticked is forgotten when
 * the filters change.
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
              : "Open one to reroll it, reuse its settings, or send it on; hover one to delete it, or tick several to delete them together."}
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
        <GalleryStoreProvider key={`${query.kind}:${query.favorites}`}>
          <ul className='flex flex-wrap gap-1 [--row-height:20rem] after:grow-1000000'>
            {results.page.data.map((item) => (
              <GalleryTile
                key={item.asset.id}
                item={item}
                href={viewerHref(query, item.asset.id)}
              />
            ))}
          </ul>
          <GallerySelectionBar ids={results.page.data.map((item) => item.asset.id)} />
        </GalleryStoreProvider>
      )}

      <GalleryLoader hasMore={page.nextPage !== null} />
      <GalleryViewer key={assetId ?? "none"} job={viewed} assetId={assetId} />
    </section>
  )
}
