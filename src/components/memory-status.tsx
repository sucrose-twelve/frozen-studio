"use client"

import { Tooltip } from "@heroui/react"

import { useEngine } from "@/hooks"
import { cls } from "@/libs/utils"

const GIBIBYTE = 1024 ** 3

const gigabytes = (bytes: number) => (bytes / GIBIBYTE).toFixed(1)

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
    <span className='flex justify-between gap-4'>
      <span className='font-medium'>{label}</span>
      <span className='font-mono tabular-nums'>
        {gigabytes(usage.used)} GB used · {gigabytes(usage.total - usage.used)} GB free
      </span>
    </span>
  )
}

/**
 * One machine's RAM and VRAM as the tooltip lists them, used and free.
 *
 * @param title - Which machine, when the tooltip lists two
 */
function MemoryLines({
  title,
  memory
}: Readonly<{ title?: string; memory: Engine.Memory }>) {
  return (
    <span className='flex flex-col gap-1'>
      {title ? <span className='text-muted font-semibold'>{title}</span> : null}
      <MemoryLine label='RAM' usage={memory.ram} />
      {memory.vram ? (
        <MemoryLine label='VRAM' usage={memory.vram} />
      ) : (
        <span className='text-muted'>VRAM can't be read: nvidia-smi didn't answer.</span>
      )}
    </span>
  )
}

/**
 * The header's memory chip: this PC's RAM and VRAM, used out of total, with what is free on hover. While
 * the GPU pod answers, the chip shows the VRAM of both instead (the header has no room for four gauges),
 * and the tooltip has all of it. Read by the worker, so it is hidden while the worker isn't running.
 */
export function MemoryStatus() {
  const engine = useEngine()
  if (!engine) return null

  const { memory } = engine
  const podMemory = engine.podEngine?.memory ?? null

  return (
    <Tooltip delay={200}>
      <Tooltip.Trigger>
        <span className='border-border bg-surface text-foreground inline-flex h-8 items-center gap-4 rounded-sm border px-3 text-xs font-medium whitespace-nowrap'>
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
        </span>
      </Tooltip.Trigger>
      <Tooltip.Content placement='bottom' className='flex flex-col gap-3 text-xs'>
        {podMemory ? (
          <>
            <MemoryLines title='This PC' memory={memory} />
            <MemoryLines title='GPU pod' memory={podMemory} />
          </>
        ) : (
          <MemoryLines memory={memory} />
        )}
      </Tooltip.Content>
    </Tooltip>
  )
}
