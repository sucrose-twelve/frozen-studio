"use client"

import { AlertDialog, Button, toast, useOverlayState } from "@heroui/react"
import { Bin, ListChecks, X } from "@keyline-icons/react"
import { useRouter, useSearchParams } from "next/navigation"
import { useCallback, useMemo, useState } from "react"

import { deleteAssets } from "@/actions/assets/delete"
import { useGalleryStore } from "@/stores/gallery"

const ICON = { size: 15, strokeWidth: 1.75 } as const

/**
 * The bar that comes up at the bottom of the gallery once a result is ticked: how many are, ticking every
 * result loaded so far, unticking them all, and deleting them together after asking. Each goes as the
 * single delete would: an image with its cutout, and a job with its last result.
 *
 * @param ids - The results the gallery has loaded, in order: what "Select all" ticks
 */
export function GallerySelectionBar({ ids }: Readonly<{ ids: readonly string[] }>) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const selected = useGalleryStore((state) => state.selected)
  const selectAll = useGalleryStore((state) => state.selectAll)
  const clear = useGalleryStore((state) => state.clear)
  const dialog = useOverlayState()
  const [isDeleting, setIsDeleting] = useState(false)

  const selectedIds = useMemo(() => Object.keys(selected), [selected])
  const count = selectedIds.length
  const isAllSelected = ids.every((id) => selected[id])
  const noun = count === 1 ? "result" : "results"

  const handleSelectAll = useCallback(() => selectAll(ids), [selectAll, ids])

  const handleDelete = useCallback(async () => {
    setIsDeleting(true)
    const result = await deleteAssets({ ids: selectedIds })
    setIsDeleting(false)

    if (!result.ok) {
      toast.danger(result.message)
      return
    }

    dialog.close()
    clear()
    if (result.failures.length > 0) {
      toast.danger(
        `${result.failures.length} of them couldn't be deleted. ${result.failures[0]}`
      )
    } else {
      toast.success(
        result.deleted === 1 ? "Deleted 1 result" : `Deleted ${result.deleted} results`
      )
    }

    // The viewer, if one of them is open in it, has nothing left to show
    const openId = searchParams.get("asset")
    if (openId && selected[openId]) {
      const params = new URLSearchParams(searchParams)
      params.delete("asset")
      const search = params.toString()
      router.replace(search ? `/gallery?${search}` : "/gallery", { scroll: false })
    } else {
      router.refresh()
    }
  }, [selectedIds, selected, dialog, clear, searchParams, router])

  if (count === 0) return null

  return (
    <>
      <div
        role='toolbar'
        aria-label='Selected results'
        className='bg-surface border-separator sticky bottom-6 z-10 mx-auto flex items-center gap-2 rounded-md border py-2 pr-2 pl-4 shadow-lg'>
        <p className='mr-2 text-sm font-medium tabular-nums'>
          {count} {noun} selected
        </p>
        <Button
          variant='tertiary'
          size='sm'
          isDisabled={isAllSelected}
          onPress={handleSelectAll}>
          <ListChecks {...ICON} />
          Select all {ids.length}
        </Button>
        <Button variant='tertiary' size='sm' onPress={clear}>
          <X {...ICON} />
          Clear
        </Button>
        <Button variant='danger' size='sm' onPress={dialog.open}>
          <Bin {...ICON} />
          Delete
        </Button>
      </div>

      <AlertDialog.Backdrop isOpen={dialog.isOpen} onOpenChange={dialog.setOpen}>
        <AlertDialog.Container>
          <AlertDialog.Dialog className='max-w-[400px]'>
            <AlertDialog.Header>
              <AlertDialog.Icon status='danger' />
              <AlertDialog.Heading>
                Delete {count} {noun}?
              </AlertDialog.Heading>
            </AlertDialog.Header>
            <AlertDialog.Body>
              <p>
                An image goes with its cutout if it has one, and a job left without
                results goes too. The files are deleted from disk. This can&apos;t be
                undone.
              </p>
            </AlertDialog.Body>
            <AlertDialog.Footer>
              <Button slot='close' variant='tertiary'>
                Cancel
              </Button>
              <Button variant='danger' isPending={isDeleting} onPress={handleDelete}>
                Delete {count}
              </Button>
            </AlertDialog.Footer>
          </AlertDialog.Dialog>
        </AlertDialog.Container>
      </AlertDialog.Backdrop>
    </>
  )
}
