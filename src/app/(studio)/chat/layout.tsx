import { notFound } from "next/navigation"

import { isPausedKind } from "@/libs/job"

/**
 * While Chat is switched off for now (`PAUSED_KINDS`), its pages answer 404, whatever the URL.
 */
export default function ChatLayout({
  children
}: Readonly<{ children: React.ReactNode }>) {
  if (isPausedKind("chat")) notFound()

  return children
}
