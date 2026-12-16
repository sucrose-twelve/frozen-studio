"use client"

import { useCallback, useEffect, useState } from "react"

const STORAGE_PREFIX = "frozen:place:"

function readStoredPlace(form: string): Engine.Place | null {
  try {
    const stored = localStorage.getItem(`${STORAGE_PREFIX}${form}`)
    return stored === "pod" || stored === "local" ? stored : null
  } catch {
    // Storage can be blocked (a private window): the form starts on this PC
    return null
  }
}

/**
 * Where a form's jobs run (Image, Caption), remembered in this browser per form. Without a pod set up it is
 * always this PC, whatever was remembered.
 *
 * Read after mounting: the server renders the form without the browser's storage, and both must agree.
 *
 * @param form - Which form's choice, the key it is kept under
 * @param isPodMode - Whether a GPU pod is set up (`Engine.Status.isPodMode`)
 */
export function usePlace(form: "image" | "caption" | "upscale", isPodMode: boolean) {
  const [place, setStoredPlace] = useState<Engine.Place>("local")

  useEffect(() => {
    const stored = readStoredPlace(form)
    if (stored) setStoredPlace(stored)
  }, [form])

  const setPlace = useCallback(
    (next: Engine.Place) => {
      setStoredPlace(next)
      try {
        localStorage.setItem(`${STORAGE_PREFIX}${form}`, next)
      } catch {
        // Not remembered, which only costs a click next time
      }
    },
    [form]
  )

  return [isPodMode ? place : "local", setPlace] as const
}
