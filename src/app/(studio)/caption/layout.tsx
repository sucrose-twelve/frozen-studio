import { notFound } from "next/navigation"

import { isPausedKind } from "@/libs/job"

/**
 * While Caption is switched off for now (`PAUSED_KINDS`), its pages answer 404, whatever the URL.
 */
export default function CaptionLayout({
  children
}: Readonly<{ children: React.ReactNode }>) {
  if (isPausedKind("caption")) notFound()

  return children
}
