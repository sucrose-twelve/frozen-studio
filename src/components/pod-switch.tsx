"use client"

import { Button, Popover, Spinner, toast } from "@heroui/react"
import { ChevronDown, Power, PowerOff, TriangleAlert } from "@keyline-icons/react"
import { format, formatDistanceStrict } from "date-fns"
import { useCallback, useState } from "react"

import { switchPod } from "@/actions/engine/update"
import { useEngine } from "@/hooks"
import { cls } from "@/libs/utils"

import { PodModels } from "./pod-models"

const STATE_LABELS: Record<Engine.PodState, string> = {
  off: "Off",
  starting: "Starting",
  on: "On",
  stopping: "Stopping"
}

const STATE_DOTS: Record<Engine.PodState, string> = {
  off: "bg-muted/50",
  starting: "bg-warning",
  on: "bg-success",
  stopping: "bg-warning"
}

function DetailRow({ label, value }: Readonly<{ label: string; value: string }>) {
  return (
    <li className='flex justify-between gap-4 py-1.5 text-sm'>
      <span className='text-muted'>{label}</span>
      <span className='font-mono text-xs tabular-nums'>{value}</span>
    </li>
  )
}

/**
 * The header's switch for the rented GPU pod the engines run on. Switching it on rents a card (a few
 * minutes); off lets it go, and billing for the GPU ends. A job queued while it is off switches it on, and
 * it switches itself off after a while with nothing to do: the popover says when. While it is on, the
 * popover also lists its models and how far each is copied to the pod's disk (`PodModels`).
 *
 * Shown only while the worker manages a pod (`Engine.Status.pod`).
 */
export function PodSwitch() {
  const engine = useEngine()
  const [isAsking, setIsAsking] = useState(false)
  const pod = engine?.pod ?? null

  const handleSwitch = useCallback(async (action: "start" | "stop") => {
    setIsAsking(true)
    const result = await switchPod({ action })
    setIsAsking(false)
    if (!result.ok) toast.danger(result.message)
  }, [])

  if (!pod) return null

  const isBusy = pod.state === "starting" || pod.state === "stopping"
  const now = Date.now()

  return (
    <Popover>
      <Popover.Trigger
        aria-label='GPU pod'
        className='border-border bg-surface text-foreground hover:bg-surface-secondary inline-flex h-8 items-center gap-2 rounded-sm border px-3 text-xs font-medium whitespace-nowrap transition-colors'>
        {isBusy ? (
          <Spinner size='sm' color='current' className='size-3' />
        ) : (
          <span className={cls("size-2 rounded-full", STATE_DOTS[pod.state])} />
        )}
        GPU {pod.state === "on" && pod.gpu ? pod.gpu : STATE_LABELS[pod.state]}
        <ChevronDown size={14} strokeWidth={1.75} className='text-muted' />
      </Popover.Trigger>
      <Popover.Content placement='bottom end' className='w-96'>
        <Popover.Dialog>
          <Popover.Heading className='text-sm font-semibold'>GPU pod</Popover.Heading>

          <ul className='divide-separator mt-2 divide-y'>
            <DetailRow label='State' value={pod.step ?? STATE_LABELS[pod.state]} />
            {pod.gpu ? <DetailRow label='Card' value={pod.gpu} /> : null}
            {pod.costPerHour !== null ? (
              <DetailRow label='Cost' value={`$${pod.costPerHour.toFixed(2)} / hour`} />
            ) : null}
            {pod.startedAt !== null && pod.state === "on" ? (
              <DetailRow
                label='Running for'
                value={formatDistanceStrict(pod.startedAt, now)}
              />
            ) : null}
            {pod.state === "on" ? (
              <DetailRow
                label='Switches off'
                value={
                  pod.idleOffAt !== null
                    ? `at ${format(pod.idleOffAt, "HH:mm")} if nothing runs`
                    : "not while a job runs"
                }
              />
            ) : null}
          </ul>

          {pod.state === "on" && engine?.podEngine ? (
            <div className='border-separator mt-3 border-t pt-3'>
              <PodModels staging={engine.podEngine.staging} />
            </div>
          ) : null}

          <p className='text-muted mt-3 text-xs'>
            {pod.state === "off"
              ? `Starting rents a card and takes a few minutes. A job queued while it is off starts it too. It switches off after ${pod.idleMinutes} minutes with nothing to do.`
              : "Switching off lets the card go: billing for it ends, and the models stay on the volume."}
          </p>

          {pod.error ? (
            <p className='bg-danger/10 text-danger mt-3 flex gap-2 rounded-sm p-2.5 text-xs whitespace-pre-line'>
              <TriangleAlert size={14} strokeWidth={1.75} className='mt-px shrink-0' />
              <span>{pod.error}</span>
            </p>
          ) : null}

          <div className='mt-4 flex justify-end'>
            {pod.state === "off" ? (
              <Button
                size='sm'
                isPending={isAsking}
                onPress={() => void handleSwitch("start")}>
                <Power size={14} strokeWidth={1.75} />
                Start
              </Button>
            ) : (
              <Button
                size='sm'
                variant='danger-soft'
                isDisabled={pod.state === "stopping"}
                isPending={isAsking}
                onPress={() => void handleSwitch("stop")}>
                <PowerOff size={14} strokeWidth={1.75} />
                {pod.state === "starting" ? "Cancel" : "Switch off"}
              </Button>
            )}
          </div>
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  )
}
