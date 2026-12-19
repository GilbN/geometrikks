import { useLayoutEffect, useState } from "react"
import { observeSettledResize } from "@/lib/layout-transition"

export function useBandWidth(enabled: boolean) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    if (!container || !enabled) return
    setWidth(container.clientWidth)
    return observeSettledResize(container, { onResize: (size) => setWidth(size.width) })
  }, [container, enabled])
  return [setContainer, enabled ? width : 0] as const
}

// Nested open curves give the crest a soft edge. A ring can cross a steep band twice.
const tail = [
  [0, -59],
  [0.055, -44],
  [0.2, -33],
  [0.4, -23],
  [0.69, -12],
  [0.81, -6.4],
  [0.92, -3.4],
  [1, 0],
]
const head = [
  [0, 21],
  [0.035, 15],
  [0.16, 10.2],
  [0.48, 5.9],
  [0.84, 2.7],
  [1, 0],
]

function sample(stops: number[][], level: number) {
  const index = stops.findIndex(([value]) => value >= level)
  const [lo, start] = stops[index - 1]
  const [hi, end] = stops[index]
  return start + ((end - start) * (level - lo)) / (hi - lo)
}

function tint(level: number) {
  return level > 0.93 ? "#def7ff" : level > 0.78 ? "#c7eeff" : level > 0.47 ? "#b1deff" : "#a4d2ff"
}

function texture(thin: boolean) {
  const canvas = document.createElement("canvas")
  canvas.width = 512
  canvas.height = thin ? 1 : 384
  const ctx = canvas.getContext("2d")!
  ctx.scale(canvas.width / 94, canvas.height / 200)
  ctx.translate(73, 100)
  if (thin) {
    const fade = ctx.createLinearGradient(-59, 0, 21, 0)
    for (const [level, position] of [...tail, ...head.slice(0, -1).reverse()]) {
      fade.addColorStop(
        (position + 59) / 80,
        tint(level) +
          Math.round(level * 255)
            .toString(16)
            .padStart(2, "0"),
      )
    }
    ctx.fillStyle = fade
    ctx.fillRect(-73, -100, 94, 200)
  } else {
    const bow = 13.4
    const layers = 32
    for (let i = 0; i < layers; i++) {
      const level = (i + 0.5) / layers
      const back = sample(tail, level)
      const front = sample(head, level)
      ctx.beginPath()
      ctx.moveTo(back - bow, -100)
      ctx.quadraticCurveTo(back + bow, 0, back - bow, 100)
      ctx.lineTo(front - bow, 100)
      ctx.quadraticCurveTo(front + bow, 0, front - bow, -100)
      ctx.fillStyle = tint(level)
      ctx.globalAlpha = 1 / (layers - i)
      ctx.fill()
    }
  }
  return canvas
}

function hash(key: string) {
  let value = 0
  for (const char of key) value = (Math.imul(value, 37) + char.charCodeAt(0)) >>> 0
  return value
}

export function wavePhase(middle: string, outer: string, incoming: boolean) {
  // The second wave starts as the incoming wave reaches the middle column.
  const stagger = hash(outer) % 3
  return (hash(middle) % 4416) + 2400 * (incoming ? stagger * 0.067 : -0.96 - stagger * 0.052)
}

let thinCrest: HTMLCanvasElement | undefined
let curvedCrest: HTMLCanvasElement | undefined

export type Painted = {
  start: number
  end: number
  thickness: number
  visibility: number
  opacity: number
  light: number
  clip: Path2D
}

export function waveLayer(canvas: HTMLCanvasElement, width: number, height: number) {
  const ctx = canvas.getContext("2d")
  if (!width || !ctx) return
  const ratio = Math.min(2, window.devicePixelRatio || 1)
  const w = Math.round(width * ratio)
  const h = Math.round(height * ratio)
  if (canvas.width !== w) canvas.width = w
  if (canvas.height !== h) canvas.height = h
  ctx.setTransform(w / 100, 0, 0, h / height, 0, 0)
  let bottomLeft = 0
  let bottomRight = 0
  return {
    clear() {
      bottomLeft = bottomRight = 0
      ctx.clearRect(0, 0, 100, height)
    },
    draw(band: Painted, time: number) {
      const { clip: path, start, end, thickness, visibility } = band
      const opacity = band.opacity * visibility
      const highlight = band.light
      // Later bands cover the light from earlier bands at crossings.
      if (start < bottomLeft || end < bottomRight) {
        ctx.globalCompositeOperation = "destination-out"
        ctx.globalAlpha = opacity
        ctx.fill(path)
      }
      const phase = ((time + 4416) % 4416) / 2400 - 0.38
      if (thickness <= 1.25) return
      const dy = end - start
      const extent = Math.hypot(0.56 * thickness, 0.55 * dy, 9)
      // The viewBox spans 100 units horizontally. Calculate the tilt in pixels first.
      const tilt = (0.42 * dy) / (width ** 2 + dy ** 2 + thickness ** 2)
      const flat = width * 0.134 * (thickness / (2 * extent)) ** 2 < 1.45
      const sprite = flat ? (thinCrest ??= texture(true)) : (curvedCrest ??= texture(false))
      const strength = Math.min(1, (thickness - 1.25) / 7.75)
      const fade = Math.min(1, (phase + 0.38) / 0.22, (1.46 - phase) / 0.24)
      bottomLeft = Math.max(bottomLeft, start + thickness)
      bottomRight = Math.max(bottomRight, end + thickness)
      ctx.save()
      ctx.clip(path)
      ctx.globalCompositeOperation = "source-over"
      ctx.globalAlpha =
        fade * visibility * (highlight * 0.62 + (1 - highlight) * band.opacity * 0.43 * strength)
      ctx.transform(
        1,
        dy / 100,
        -tilt * extent,
        ((1 - tilt * dy) * extent) / 100,
        phase * 100,
        start + thickness / 2 + phase * dy,
      )
      ctx.drawImage(sprite, -73, -100, 94, 200)
      ctx.restore()
    },
  }
}
