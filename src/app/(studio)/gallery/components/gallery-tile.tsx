"use client"

import { Checkbox } from "@heroui/react"
import { Film, Images } from "@keyline-icons/react"
import { Star } from "@keyline-icons/react/fill"
import Image from "next/image"
import NextLink from "next/link"
import { useCallback } from "react"

import type { GalleryItem } from "@/actions/jobs/read"
import { cls } from "@/libs/utils"
import { useGalleryStore } from "@/stores/gallery"

import { DeleteAssetButton } from "../../components/delete-asset-button"
import { aspectOf, isLastResultOf } from "../../utils"

/**
 * One picture: a link that opens it in the viewer, a box in its top-left corner that ticks it for deleting
 * together with others (`GallerySelectionBar`), and a button in its bottom-right corner that deletes this
 * picture alone (`DeleteAssetButton`), not its whole job. The link replaces the history entry and keeps the
 * scroll, so closing the viewer is where it was. A picture whose job made more than one (of its role) shows
 * how many in its top-right corner: the viewer pages through them all.
 *
 * While anything is ticked, a press on a picture ticks or unticks it instead of opening it, every box shows,
 * and the delete buttons hide: the bar deletes them.
 *
 * The tile is one item of a justified row (see `Gallery`): it starts `--row-height` tall at its own
 * aspect, and grows by its aspect too, so every tile of a row ends up the same height and the row fills
 * the width exactly.
 *
 * The box and the button sit beside the link, not inside it: a control in a link is not valid, and its
 * press would follow the link. They show on hover or keyboard focus, and always where there is no hover
 * (touch).
 */
export function GalleryTile({
  item,
  href
}: Readonly<{ item: GalleryItem; href: string }>) {
  const { asset } = item
  const aspect = aspectOf(asset)
  const isSelected = useGalleryStore((state) => !!state.selected[asset.id])
  const isSelecting = useGalleryStore((state) => Object.keys(state.selected).length > 0)
  const toggle = useGalleryStore((state) => state.toggle)

  const handleToggle = useCallback(() => toggle(asset.id), [toggle, asset.id])
  const handleLinkClick = useCallback(
    (event: React.MouseEvent<HTMLAnchorElement>) => {
      if (!isSelecting) return

      event.preventDefault()
      toggle(asset.id)
    },
    [isSelecting, toggle, asset.id]
  )

  return (
    <li
      className='group relative'
      style={{ flexGrow: aspect, flexBasis: `calc(var(--row-height) * ${aspect})` }}>
      <NextLink
        href={href}
        replace
        scroll={false}
        prefetch={false}
        onClick={handleLinkClick}
        style={{ aspectRatio: aspect }}
        className={cls(
          "relative block w-full overflow-hidden rounded-sm outline-offset-2 transition-[outline-color]",
          asset.role === "cutout" ? "use-checkerboard" : "bg-surface-secondary",
          isSelected ? "outline-accent outline-2" : "outline-transparent"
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

        {item.setSize > 1 || asset.isFavorite ? (
          <span className='absolute top-2 right-2 flex gap-1'>
            {item.setSize > 1 ? (
              <span className='bg-night/70 text-frost inline-flex h-7 items-center gap-1 rounded-sm px-2 text-xs font-medium tabular-nums'>
                <Images size={14} strokeWidth={1.75} aria-hidden />
                {item.setSize}
                <span className='sr-only'>images</span>
              </span>
            ) : null}
            {asset.isFavorite ? (
              <span className='bg-night/70 text-warning grid size-7 place-items-center rounded-sm'>
                <Star size={14} />
              </span>
            ) : null}
          </span>
        ) : null}
      </NextLink>

      <div
        className={cls(
          "bg-night/70 absolute top-2 left-2 grid size-7 place-items-center rounded-sm transition-opacity",
          isSelecting || isSelected
            ? "opacity-100"
            : "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
        )}>
        <Checkbox
          aria-label='Select this result'
          isSelected={isSelected}
          onChange={handleToggle}>
          <Checkbox.Content>
            <Checkbox.Control>
              <Checkbox.Indicator />
            </Checkbox.Control>
          </Checkbox.Content>
        </Checkbox>
      </div>

      {isSelecting ? null : (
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
      )}
    </li>
  )
}
