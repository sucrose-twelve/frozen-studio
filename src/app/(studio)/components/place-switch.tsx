"use client"

import { PLACE_LABELS } from "@/constants"

import { FormSection } from "./form-parts"
import { OptionGroup, type Option } from "./option-group"

const PLACE_OPTIONS: Option<Engine.Place>[] = [
  { value: "pod", label: PLACE_LABELS.pod },
  { value: "local", label: PLACE_LABELS.local }
]

/**
 * Where a form's jobs run, for the forms that can run on either side (Image, Caption): the GPU pod or this
 * PC. Shown only when a pod is set up. The Model list under it shows what the chosen side has.
 *
 * A pod that is off can still be picked: the first job starts it, which the note says.
 */
export function PlaceSwitch({
  engine,
  value,
  onChange
}: Readonly<{
  engine: Engine.Status | null
  value: Engine.Place
  onChange: (place: Engine.Place) => void
}>) {
  if (!engine?.isPodMode) return null

  const isPodOff = engine.pod !== null && engine.pod.state === "off"

  return (
    <FormSection title='Run on'>
      <OptionGroup
        label='Run on'
        value={value}
        options={PLACE_OPTIONS}
        onChange={onChange}
      />
      {value === "pod" && isPodOff ? (
        <p className='text-muted text-xs'>
          The GPU pod is off. The first job starts it, which takes a few minutes.
        </p>
      ) : null}
    </FormSection>
  )
}
