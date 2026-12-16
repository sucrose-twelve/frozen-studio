"use client"

import { useEffect, useRef } from "react"

import { cls } from "@/libs/utils"

/**
 * Frames per second the dots are redrawn at. They pulse slowly, and the GPU is busy generating meanwhile, so
 * half the screen's rate is plenty. This only sets how smooth the motion is, not how fast: a dot's
 * brightness follows the clock (`speed`), so fewer frames make it choppier, not slower.
 */
const FPS = 30

/**
 * Above this brightness (0–1) a dot starts to glow, more the closer it gets to 1, so a glow fades in and out
 * instead of switching on: switched, it read as blinking however slow the pulse was.
 */
const GLOW_FROM = 0.97

/**
 * A grid of dots whose brightness pulses, each at its own pace, the brightest glowing for a moment: a
 * calm sign that something is working. It fills its positioned parent, behind the content, and fades out
 * towards the edges.
 *
 * Drawn on a canvas at the screen's pixel ratio, redrawn when the parent changes size. With reduced motion
 * asked for, the dots are drawn once and stay still. The colours are the theme's: `--glacier` dots and a
 * `--frost` glow.
 *
 * @param gap - Distance between dot centres, in CSS pixels
 * @param radius - A dot's radius, in CSS pixels
 * @param speed - The range a dot's pulse speed is picked from, in radians per second: a full pulse takes
 *   2π / speed seconds, from about 16 to 52 at the defaults
 */
export function DottedGlowBackground({
  gap = 12,
  radius = 1.2,
  speed = [0.12, 0.4],
  className
}: Readonly<{
  gap?: number
  radius?: number
  speed?: readonly [number, number]
  className?: string
}>) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [minSpeed, maxSpeed] = speed

  useEffect(() => {
    const canvas = canvasRef.current
    const context = canvas?.getContext("2d")
    const parent = canvas?.parentElement
    if (!canvas || !context || !parent) return

    const styles = getComputedStyle(canvas)
    const dotColor = styles.getPropertyValue("--glacier").trim() || "#a3a3a3"
    const glowColor = styles.getPropertyValue("--frost").trim() || "#fafafa"
    const isStill = matchMedia("(prefers-reduced-motion: reduce)").matches

    let xs = new Float32Array(0)
    let ys = new Float32Array(0)
    let phases = new Float32Array(0)
    let speeds = new Float32Array(0)
    let ratio = 1

    const draw = (seconds: number) => {
      context.clearRect(0, 0, canvas.width, canvas.height)
      const size = radius * ratio

      // Every dot at its brightness first, without a shadow, which is what makes drawing slow
      context.shadowBlur = 0
      context.fillStyle = dotColor
      const bright: { index: number; glow: number }[] = []
      for (let index = 0; index < xs.length; index++) {
        const wave = 0.5 + 0.5 * Math.sin(seconds * speeds[index] + phases[index])
        if (wave > GLOW_FROM)
          bright.push({ index, glow: (wave - GLOW_FROM) / (1 - GLOW_FROM) })
        context.globalAlpha = 0.12 + 0.4 * wave ** 3
        context.beginPath()
        context.arc(xs[index], ys[index], size, 0, Math.PI * 2)
        context.fill()
      }

      // Then the glow over the brightest, as strong as they are past `GLOW_FROM`
      context.fillStyle = glowColor
      context.shadowColor = glowColor
      context.shadowBlur = 8 * ratio
      for (const { index, glow } of bright) {
        context.globalAlpha = 0.5 * glow ** 2
        context.beginPath()
        context.arc(xs[index], ys[index], size * 1.2, 0, Math.PI * 2)
        context.fill()
      }
    }

    // A new grid for the parent's size: dots on `gap`, centred, each with its own phase and pace
    const layout = () => {
      ratio = window.devicePixelRatio || 1
      const { width, height } = parent.getBoundingClientRect()
      canvas.width = Math.round(width * ratio)
      canvas.height = Math.round(height * ratio)

      const columns = Math.floor(width / gap)
      const rows = Math.floor(height / gap)
      const offsetX = (width - (columns - 1) * gap) / 2
      const offsetY = (height - (rows - 1) * gap) / 2
      const count = Math.max(columns, 0) * Math.max(rows, 0)
      xs = new Float32Array(count)
      ys = new Float32Array(count)
      phases = new Float32Array(count)
      speeds = new Float32Array(count)
      for (let index = 0; index < count; index++) {
        xs[index] = (offsetX + (index % columns) * gap) * ratio
        ys[index] = (offsetY + Math.floor(index / columns) * gap) * ratio
        phases[index] = Math.random() * Math.PI * 2
        speeds[index] = minSpeed + Math.random() * (maxSpeed - minSpeed)
      }

      if (isStill) draw(0)
    }

    layout()
    const observer = new ResizeObserver(layout)
    observer.observe(parent)

    let frame = 0
    let last = 0
    const tick = (time: number) => {
      frame = requestAnimationFrame(tick)
      if (time - last < 1000 / FPS) return
      last = time
      draw(time / 1000)
    }
    if (!isStill) frame = requestAnimationFrame(tick)

    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [gap, radius, minSpeed, maxSpeed])

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      className={cls(
        "pointer-events-none absolute inset-0 size-full [mask-image:radial-gradient(ellipse_at_center,black_25%,transparent_75%)] opacity-60 transition-opacity duration-700 starting:opacity-0",
        className
      )}
    />
  )
}
