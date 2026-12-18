import { z } from "zod"

export const podSwitchValidator = z.object({
  action: z.enum(["start", "stop"])
})

export type PodSwitchValidator = z.infer<typeof podSwitchValidator>

export const comfyAutoFreeValidator = z.object({
  isOn: z.boolean()
})

export type ComfyAutoFreeValidator = z.infer<typeof comfyAutoFreeValidator>
