"use client"

import { CircleCheck, CloudDownload, Database, Hourglass } from "@keyline-icons/react"
import { useMemo } from "react"

import { JOB_KIND_LABELS } from "@/constants"
import { modelLabel } from "@/libs/model-name"

const GIGABYTE = 1e9

/**
 * The order the groups are listed in, by what their models are for.
 */
const GROUPS = ["image", "cutout", "caption", "chat", "video"] as const

type Group = (typeof GROUPS)[number]

/**
 * What a model is for, from where it sits on the volume: ComfyUI's background removal model is Cutout's,
 * the rest of ComfyUI's are Image's.
 */
function groupOf(copy: Engine.PodModelCopy): Group | null {
  if (copy.kind === "comfyui") {
    return copy.path.startsWith("background_removal/") ? "cutout" : "image"
  }
  if (copy.kind === "caption" || copy.kind === "chat" || copy.kind === "video")
    return copy.kind
  return null
}

/**
 * The part of a model a file is, when it isn't the model itself: a text encoder, a VAE, a LoRA.
 */
function partOf(copy: Engine.PodModelCopy) {
  const path = copy.path.toLowerCase()
  if (path.startsWith("text_encoders/") || /text.?encoder/.test(path))
    return "text encoder"
  if (path.startsWith("vae/") || /vae/.test(path)) return "VAE"
  if (path.startsWith("loras/")) return "LoRA"
  if (path.startsWith("latent_upscale_models/")) return "upscaler"
  return null
}

function gigabytes(bytes: number) {
  return `${(bytes / GIGABYTE).toFixed(1)} GB`
}

/**
 * A model's state, as a short word and an icon: ready on the pod's disk, being copied there (with how far),
 * waiting its turn, or left on the volume.
 */
function CopyState({ copy }: Readonly<{ copy: Engine.PodModelCopy }>) {
  switch (copy.state) {
    case "ready":
      return (
        <span className='text-success inline-flex items-center gap-1'>
          <CircleCheck size={13} strokeWidth={1.75} />
          Ready
        </span>
      )
    case "copying":
      return (
        <span className='text-warning inline-flex items-center gap-1'>
          <CloudDownload size={13} strokeWidth={1.75} />
          {copy.copied !== null && copy.size > 0
            ? `${Math.min(99, Math.floor((copy.copied / copy.size) * 100))}%`
            : "Copying"}
        </span>
      )
    case "waiting":
      return (
        <span className='text-muted inline-flex items-center gap-1'>
          <Hourglass size={13} strokeWidth={1.75} />
          Waiting
        </span>
      )
    case "volume":
      return (
        <span className='text-muted inline-flex items-center gap-1'>
          <Database size={13} strokeWidth={1.75} />
          On the volume
        </span>
      )
  }
}

/**
 * The pod's models in its header popover, by what they are for, each with how far it is copied from the
 * global volume to the pod's own disk: a model there loads in seconds, one still on the volume takes
 * minutes. ComfyUI's (Image, Cutout) are copied after every start (`stage.sh`), and can be used while
 * they copy, only slowly; the chat, caption and Animate models are copied when a job first needs them, and
 * that job waits for the copy.
 */
export function PodModels({ staging }: Readonly<{ staging: Engine.PodModelCopy[] }>) {
  const groups = useMemo(() => {
    const byGroup = new Map<Group, Engine.PodModelCopy[]>()
    for (const copy of staging) {
      const group = groupOf(copy)
      if (group) byGroup.set(group, [...(byGroup.get(group) ?? []), copy])
    }
    return GROUPS.flatMap((group) => {
      const copies = byGroup.get(group)
      return copies ? [{ group, copies }] : []
    })
  }, [staging])

  if (staging.length === 0) {
    return <p className='text-muted text-xs'>The pod hasn't listed its models yet.</p>
  }

  const readyCount = staging.filter((copy) => copy.state === "ready").length

  return (
    <section className='flex flex-col gap-2'>
      <div className='flex items-baseline justify-between'>
        <h3 className='text-sm font-semibold'>Models</h3>
        <span className='text-muted text-xs'>
          {readyCount} of {staging.length} on the pod's disk
        </span>
      </div>

      <div className='flex max-h-80 flex-col gap-3 overflow-y-auto pr-1'>
        {groups.map(({ group, copies }) => (
          <div key={group} className='flex flex-col'>
            <span className='text-muted text-[11px] font-medium tracking-wide uppercase'>
              {JOB_KIND_LABELS[group]}
            </span>
            <ul className='divide-separator divide-y'>
              {copies.map((copy) => {
                const part = partOf(copy)
                const name = copy.path.split("/").pop() ?? copy.path

                return (
                  <li
                    key={`${copy.kind}/${copy.path}`}
                    className='flex items-center justify-between gap-3 py-1.5 text-xs'>
                    <span className='min-w-0'>
                      <span className='block truncate' title={copy.path}>
                        {modelLabel(name)}
                      </span>
                      <span className='text-muted'>
                        {[part, gigabytes(copy.size)].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                    <span className='shrink-0 font-medium'>
                      <CopyState copy={copy} />
                    </span>
                  </li>
                )
              })}
            </ul>
          </div>
        ))}
      </div>
    </section>
  )
}
