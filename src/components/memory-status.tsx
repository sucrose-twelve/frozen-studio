"use client"

import { Button, Popover, Switch, toast } from "@heroui/react"
import { ChevronDown, Eraser } from "@keyline-icons/react"
import { format } from "date-fns"
import { useCallback, useState } from "react"

import { freeComfyVram, setComfyAutoFree } from "@/actions/engine/update"
import { useEngine } from "@/hooks"
import { modelLabel } from "@/libs/model-name"
import { cls } from "@/libs/utils"

const GIBIBYTE = 1024 ** 3

const gigabytes = (bytes: number) => (bytes / GIBIBYTE).toFixed(1)

/**
 * Models ComfyUI holds without a file of their own go by their class; these read better in words.
 */
const CLASS_LABELS: Record<string, string> = {
  KVCacheModel: "KV cache",
  RRDBNet: "Upscale model"
}

/**
 * A held model's name: each of its files as the forms name it, or its class.
 */
function heldModelLabel(name: string) {
  if (CLASS_LABELS[name]) return CLASS_LABELS[name]

  return name
    .split(" + ")
    .map((part) => (/\.\w+$/.test(part) ? modelLabel(part) : part))
    .join(" + ")
}

/**
 * The used figure turns amber past three quarters and red past nine tenths: by then a model load may spill
 * into system RAM, or out of it into the page file.
 */
function usedClassOf(usage: Engine.MemoryUsage) {
  const share = usage.used / usage.total
  return share >= 0.9 ? "text-danger" : share >= 0.75 ? "text-warning" : undefined
}

function MemoryGauge({
  label,
  usage
}: Readonly<{ label: string; usage: Engine.MemoryUsage }>) {
  return (
    <span className='inline-flex items-center gap-2'>
      <span className='text-muted'>{label}</span>
      <span className='font-mono tabular-nums'>
        <span className={cls(usedClassOf(usage))}>{gigabytes(usage.used)}</span>/
        {gigabytes(usage.total)} GB
      </span>
    </span>
  )
}

function MemoryLine({
  label,
  usage
}: Readonly<{ label: string; usage: Engine.MemoryUsage }>) {
  return (
    <span className='flex justify-between gap-4 text-xs'>
      <span className='font-medium'>{label}</span>
      <span className='font-mono tabular-nums'>
        {gigabytes(usage.used)} GB used · {gigabytes(usage.total - usage.used)} GB free
      </span>
    </span>
  )
}

/**
 * One machine's RAM and VRAM, used and free.
 *
 * @param title - Which machine, when the popover lists two
 */
function MemoryLines({
  title,
  memory
}: Readonly<{ title?: string; memory: Engine.Memory }>) {
  return (
    <span className='flex flex-col gap-1'>
      {title ? <span className='text-muted text-xs font-semibold'>{title}</span> : null}
      <MemoryLine label='RAM' usage={memory.ram} />
      {memory.vram ? (
        <MemoryLine label='VRAM' usage={memory.vram} />
      ) : (
        <span className='text-muted text-xs'>
          VRAM can't be read: nvidia-smi didn't answer.
        </span>
      )}
    </span>
  )
}

/**
 * What Frozen's ComfyUI on this PC holds in VRAM, model by model, with a button to let it all go and a
 * switch that does so after an idle hour. Only ComfyUI's own models: the other programs on the card keep
 * theirs.
 */
function ComfyMemory({ comfy }: Readonly<{ comfy: Engine.ComfyMemory }>) {
  const [isFreeing, setIsFreeing] = useState(false)
  // The switch moves at once; the worker's status catches up a beat later
  const [autoFree, setAutoFree] = useState<boolean | null>(null)
  const isAutoFree = autoFree ?? comfy.isAutoFree
  if (autoFree !== null && autoFree === comfy.isAutoFree) setAutoFree(null)

  const handleFree = useCallback(async () => {
    setIsFreeing(true)
    const result = await freeComfyVram()
    setIsFreeing(false)
    if (!result.ok) toast.danger("Couldn't ask the worker to free VRAM.")
  }, [])

  const handleAutoFree = useCallback(async (isOn: boolean) => {
    setAutoFree(isOn)
    const result = await setComfyAutoFree({ isOn })
    if (!result.ok) {
      setAutoFree(null)
      toast.danger(result.message)
    }
  }, [])

  const models = comfy.models ?? []
  const autoFreeNote = !isAutoFree
    ? "ComfyUI keeps its models until it needs the room."
    : comfy.isBusy
      ? "Counts from when the job on this PC is done."
      : comfy.freeAt !== null
        ? `At ${format(comfy.freeAt, "HH:mm")} if no job runs on this PC.`
        : "After an hour with no job on this PC."

  return (
    <div className='border-separator flex flex-col gap-3 border-t pt-3'>
      <div className='flex items-baseline justify-between gap-4 text-xs'>
        <span className='font-semibold'>Frozen · ComfyUI</span>
        <span className='font-mono tabular-nums'>
          {comfy.vram !== null ? `${gigabytes(comfy.vram)} GB VRAM` : "VRAM unknown"}
        </span>
      </div>

      {comfy.models === null ? (
        <p className='text-muted text-xs'>
          ComfyUI wasn't started by Frozen, so the models it holds can't be listed.
        </p>
      ) : models.length === 0 ? (
        <p className='text-muted text-xs'>No models loaded.</p>
      ) : (
        <ul className='flex flex-col gap-1.5'>
          {models.map((model, index) => (
            <li
              key={`${model.name}-${index}`}
              className='flex items-baseline justify-between gap-4 text-xs'>
              <span className='min-w-0 truncate' title={model.name}>
                {heldModelLabel(model.name)}
              </span>
              <span className='text-muted shrink-0 font-mono tabular-nums'>
                {gigabytes(model.vram)}
                {/* Partly offloaded; a few percent either way is only bookkeeping */}
                {model.vram < model.size * 0.95 ? ` of ${gigabytes(model.size)}` : ""} GB
              </span>
            </li>
          ))}
        </ul>
      )}

      <Switch
        size='sm'
        isSelected={isAutoFree}
        onChange={(isOn) => void handleAutoFree(isOn)}>
        <Switch.Content className='text-xs'>
          <Switch.Control>
            <Switch.Thumb />
          </Switch.Control>
          Free after an hour idle
        </Switch.Content>
      </Switch>
      <p className='text-muted -mt-2 text-xs'>{autoFreeNote}</p>

      <div className='flex items-center justify-between gap-4'>
        <span className='text-muted text-xs'>Other programs keep their VRAM.</span>
        <Button
          size='sm'
          variant='secondary'
          isDisabled={comfy.isBusy || models.length === 0}
          isPending={isFreeing}
          onPress={() => void handleFree()}>
          <Eraser size={14} strokeWidth={1.75} />
          Free VRAM
        </Button>
      </div>
    </div>
  )
}

/**
 * The header's memory chip: this PC's RAM and VRAM, used out of total. While the GPU pod answers, the chip
 * shows the VRAM of both instead (the header has no room for four gauges). Pressing it lists all of it,
 * and what Frozen's ComfyUI holds on this PC (`ComfyMemory`). Read by the worker, so it is hidden while the
 * worker isn't running.
 */
export function MemoryStatus() {
  const engine = useEngine()
  if (!engine) return null

  const { memory, comfyMemory } = engine
  const podMemory = engine.podEngine?.memory ?? null

  return (
    <Popover>
      <Popover.Trigger
        aria-label='Memory'
        className='border-border bg-surface text-foreground hover:bg-surface-secondary inline-flex h-8 items-center gap-4 rounded-sm border px-3 text-xs font-medium whitespace-nowrap transition-colors'>
        {podMemory ? (
          <>
            <span className='text-muted'>VRAM</span>
            <MemoryGauge label='PC' usage={memory.vram ?? memory.ram} />
            <MemoryGauge label='Pod' usage={podMemory.vram ?? podMemory.ram} />
          </>
        ) : (
          <>
            <MemoryGauge label='RAM' usage={memory.ram} />
            {memory.vram ? <MemoryGauge label='VRAM' usage={memory.vram} /> : null}
          </>
        )}
        <ChevronDown size={14} strokeWidth={1.75} className='text-muted -ml-2' />
      </Popover.Trigger>
      <Popover.Content placement='bottom end' className='w-96'>
        <Popover.Dialog className='flex flex-col gap-3'>
          <Popover.Heading className='text-sm font-semibold'>Memory</Popover.Heading>
          {podMemory ? (
            <>
              <MemoryLines title='This PC' memory={memory} />
              <MemoryLines title='GPU pod' memory={podMemory} />
            </>
          ) : (
            <MemoryLines memory={memory} />
          )}
          {comfyMemory ? <ComfyMemory comfy={comfyMemory} /> : null}
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  )
}
