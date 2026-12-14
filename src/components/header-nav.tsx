"use client"

import {
  GalleryThumbnails,
  MessageSquare,
  ScanText,
  Sparkles
} from "@keyline-icons/react"
import NextLink from "next/link"
import { usePathname } from "next/navigation"

import { isPausedKind } from "@/libs/job"
import { cls } from "@/libs/utils"

/**
 * The sections, each with the kind of job it is for: one whose kind is paused (`PAUSED_KINDS`) isn't
 * shown.
 */
const LINKS: {
  href: string
  label: string
  Icon: typeof Sparkles
  kind: Media.JobKind | null
}[] = [
  { href: "/", label: "Studio", Icon: Sparkles, kind: null },
  { href: "/caption", label: "Caption", Icon: ScanText, kind: "caption" },
  { href: "/chat", label: "Chat", Icon: MessageSquare, kind: "chat" },
  { href: "/gallery", label: "Gallery", Icon: GalleryThumbnails, kind: null }
]

const SHOWN_LINKS = LINKS.filter((link) => link.kind === null || !isPausedKind(link.kind))

/**
 * The header's section links, with the current one marked.
 */
export function HeaderNav() {
  const pathname = usePathname()

  return (
    <nav className='flex h-full items-center gap-x-6'>
      {SHOWN_LINKS.map(({ href, label, Icon }) => {
        // The Chat page has the character editor under it
        const isActive = href === "/chat" ? pathname.startsWith(href) : pathname === href

        return (
          <NextLink
            key={href}
            href={href}
            aria-current={isActive ? "page" : undefined}
            className={cls(
              "inline-flex h-full items-center gap-2 px-1 text-sm font-medium transition-colors",
              isActive
                ? "text-foreground border-b-2 border-b-white"
                : "text-muted hover:text-foreground"
            )}>
            <Icon size={16} strokeWidth={1.75} />
            {label}
          </NextLink>
        )
      })}
    </nav>
  )
}
