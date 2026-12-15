"use client"

import { createContext, useContext, useRef, type ReactNode } from "react"
import { useStore } from "zustand"

import { createGalleryStore, type GalleryState, type GalleryStore } from "./state"

type Store = GalleryStore | null

const StoreContext = createContext<Store>(null)

/**
 * Holds which of the gallery's results are ticked. Give it a `key` of the filters, so a change of kind starts
 * over with nothing ticked.
 */
export function GalleryStoreProvider({ children }: Readonly<{ children: ReactNode }>) {
  const storeRef = useRef<Store>(null)
  if (!storeRef.current) storeRef.current = createGalleryStore()

  return <StoreContext value={storeRef.current}>{children}</StoreContext>
}

export function useGalleryStore<T>(selector: (state: GalleryState) => T) {
  const store = useContext(StoreContext)
  if (!store) {
    throw new Error("useGalleryStore must be used within GalleryStoreProvider")
  }

  return useStore(store, selector)
}
