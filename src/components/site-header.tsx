import { Snowflake } from "@keyline-icons/react"
import NextLink from "next/link"

import { APP_NAME } from "@/constants"

import { EngineStatus } from "./engine-status"
import { HeaderNav } from "./header-nav"
import { MemoryStatus } from "./memory-status"
import { PodSwitch } from "./pod-switch"

/**
 * The bar across the top of every page: brand, the sections, and the engine's status.
 *
 * It is exactly `h-16` with its border inside, since the studio pages fill the rest of the window with
 * `h-[calc(100svh-4rem)]`: a border on top of the height made them a pixel too tall, and the page scrolled.
 */
export function SiteHeader() {
  return (
    <header className='border-separator bg-background/85 sticky top-0 z-40 h-16 border-b backdrop-blur'>
      <div className='flex h-full items-center gap-x-8 px-5'>
        <NextLink href='/' className='flex items-center gap-3'>
          <span className='bg-accent text-accent-foreground grid size-9 place-items-center rounded-sm'>
            <Snowflake size={20} strokeWidth={1.75} />
          </span>
          <span className='leading-tight'>
            <span className='block text-base font-semibold tracking-tight'>
              {APP_NAME}
            </span>
            <span className='text-muted block text-[10px] font-medium tracking-[0.18em] uppercase'>
              Local AI · Media generator
            </span>
          </span>
        </NextLink>

        <HeaderNav />

        <div className='ml-auto flex items-center gap-3'>
          <PodSwitch />
          <MemoryStatus />
          <EngineStatus />
        </div>
      </div>
    </header>
  )
}
