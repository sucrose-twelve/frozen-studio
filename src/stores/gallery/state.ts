import { createStore } from "zustand"

type State = {
  /**
   * The ids of the results ticked for deleting together, keyed for a quick look-up per tile.
   */
  selected: Record<string, true>
}

type Actions = {
  toggle: (id: string) => void
  /**
   * Ticks all of `ids`, keeping what was ticked already.
   */
  selectAll: (ids: readonly string[]) => void
  clear: () => void
}

export type GalleryState = State & Actions

export const createGalleryStore = () =>
  createStore<GalleryState>()((setState) => ({
    selected: {},
    toggle: (id) =>
      setState((state) => {
        const { [id]: isSelected, ...rest } = state.selected
        return { selected: isSelected ? rest : { ...state.selected, [id]: true } }
      }),
    selectAll: (ids) =>
      setState((state) => ({
        selected: {
          ...state.selected,
          ...Object.fromEntries(ids.map((id) => [id, true]))
        }
      })),
    clear: () => setState({ selected: {} })
  }))

export type GalleryStore = ReturnType<typeof createGalleryStore>
