"use client"

import { Button, Spinner, toast } from "@heroui/react"
import { FileAudio, X } from "@keyline-icons/react"
import { useCallback, useRef, useState } from "react"

import type { AssetView } from "@/actions/jobs/read"
import { VOICE_REFERENCE_MAX_SECONDS } from "@/constants"
import { uploadRecording } from "@/libs/upload"
import { cls } from "@/libs/utils"

/**
 * One recording of a voice, for a voice job to clone: picked or dropped as any audio file the browser can
 * play, uploaded as WAV (`uploadRecording`), and played back here once it is in.
 */
export function RecordingPicker({
  value,
  onChange,
  isDisabled = false
}: Readonly<{
  value: AssetView | null
  onChange: (asset: AssetView | null) => void
  isDisabled?: boolean
}>) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [isUploading, setIsUploading] = useState(false)
  const [isDragOver, setIsDragOver] = useState(false)

  const upload = useCallback(
    async (file: File | undefined) => {
      if (!file || isDisabled) return

      setIsUploading(true)
      try {
        const { asset, isCut } = await uploadRecording(file)
        onChange(asset)
        if (isCut) {
          toast(`Only the first ${VOICE_REFERENCE_MAX_SECONDS} seconds are kept.`)
        }
      } catch (error) {
        toast.danger(error instanceof Error ? error.message : "The upload failed")
      } finally {
        setIsUploading(false)
      }
    },
    [isDisabled, onChange]
  )

  const handleInputChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      void upload(event.target.files?.[0])
      // The same file can be picked again after it was removed
      event.target.value = ""
    },
    [upload]
  )
  const handleDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault()
      setIsDragOver(false)
      void upload(event.dataTransfer.files[0])
    },
    [upload]
  )
  const handleDragOver = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault()
      if (!isDisabled) setIsDragOver(true)
    },
    [isDisabled]
  )
  const handleDragLeave = useCallback(() => setIsDragOver(false), [])
  const handlePick = useCallback(() => inputRef.current?.click(), [])
  const handleRemove = useCallback(() => onChange(null), [onChange])

  return (
    <div
      onDrop={handleDrop}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      className={cls(
        "border-field-border bg-field flex items-center gap-2 rounded-sm border border-dashed p-2 transition-colors",
        isDragOver && "border-glacier bg-surface-secondary",
        isDisabled && "opacity-50"
      )}>
      <input
        ref={inputRef}
        type='file'
        accept='audio/*'
        hidden
        onChange={handleInputChange}
      />

      {value ? (
        <>
          <audio
            controls
            preload='metadata'
            src={value.url}
            className='h-9 min-w-0 flex-1'
          />
          <Button
            size='sm'
            variant='ghost'
            isIconOnly
            aria-label='Remove the recording'
            onPress={handleRemove}>
            <X size={16} strokeWidth={1.75} />
          </Button>
        </>
      ) : (
        <Button
          size='sm'
          variant='ghost'
          fullWidth
          isDisabled={isDisabled}
          isPending={isUploading}
          onPress={handlePick}>
          {isUploading ? (
            <Spinner size='sm' color='current' />
          ) : (
            <FileAudio size={16} strokeWidth={1.75} />
          )}
          Add a recording, or drop one here
        </Button>
      )}
    </div>
  )
}
