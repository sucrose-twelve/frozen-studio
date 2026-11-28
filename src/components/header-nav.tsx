"use client"

import {
  GalleryThumbnails,
  MessageSquare,
  ScanText,
  Sparkles
} from "@keyline-icons/react"
import NextLink from "next/link"
import { usePathname } from "next/navigation"

import { cls } from "@/libs/utils"

const LINKS = [
  { href: "/", label: "Studio", Icon: Sparkles },
  { href: "/caption", label: "Caption", Icon: ScanText },
  { href: "/chat", label: "Chat", Icon: MessageSquare },
  { href: "/gallery", label: "Gallery", Icon: GalleryThumbnails }
] as const

/**
 * The header's section links, with the current one marked.
 */
export function HeaderNav() {
  const pathname = usePathname()

  return (
    <nav className='flex h-full items-center gap-x-6'>
      {LINKS.map(({ href, label, Icon }) => {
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
