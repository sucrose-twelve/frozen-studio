import { z } from "zod"

export const podSwitchValidator = z.object({
  action: z.enum(["start", "stop"])
})

export type PodSwitchValidator = z.infer<typeof podSwitchValidator>
