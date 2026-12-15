import { z } from "zod"

export const favoriteValidator = z.object({
  id: z.uuid(),
  isFavorite: z.boolean()
})

export const assetIdValidator = z.object({ id: z.uuid() })

/**
 * The gallery's ticked results. The cap is far past what a page shows, and keeps one request from running
 * for minutes.
 */
export const assetIdsValidator = z.object({ ids: z.array(z.uuid()).min(1).max(500) })
