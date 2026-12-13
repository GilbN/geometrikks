import type { VisionPalette } from "@/lib/color-vision"

export const COUNT_SHIELD = "decision-count-shield"
export const decisionRings = ["ban", "captcha", "other"] as const
export const ringDash = [10, 8]
type Icon = (typeof decisionRings)[number] | typeof COUNT_SHIELD
type Pixels = { width: number; height: number; data: Uint8ClampedArray }
type Registry = {
  hasImage: (id: string) => boolean
  addImage: (id: string, pixels: Pixels, options: { pixelRatio: number }) => unknown
  on: (event: "styledata", handler: () => void) => unknown
  off: (event: "styledata", handler: () => void) => unknown
}

export function imageId(icon: Icon, palette: VisionPalette) {
  return `traffic-${palette.id}-${icon}`
}

function draw(icon: Icon, palette: VisionPalette): Pixels | null {
  const canvas = document.createElement("canvas")
  canvas.width = canvas.height = 64
  const ctx = canvas.getContext("2d", { willReadFrequently: true })
  if (!ctx) return null
  const colors = palette.variables
  ctx.translate(32, 32)
  if (icon === COUNT_SHIELD) {
    const color = palette.shield
    ctx.lineJoin = "round"
    ctx.moveTo(0, -24)
    ctx.lineTo(21, -15)
    ctx.quadraticCurveTo(23, 13, 0, 24)
    ctx.quadraticCurveTo(-23, 13, -21, -15)
    ctx.closePath()
    ctx.strokeStyle = palette.scheme === "dark" ? colors["--decision-ban"] : "#ffffff"
    ctx.lineWidth = 12
    ctx.stroke()
    ctx.fillStyle = color
    ctx.fill()
    ctx.strokeStyle = color
    ctx.lineWidth = 7
    ctx.stroke()
  } else {
    // MapLibre circle layers cannot dash a stroke.
    ctx.strokeStyle = icon === "other" ? colors["--status-neutral"] : colors[`--decision-${icon}`]
    ctx.lineWidth = 6
    ctx.setLineDash(ringDash)
    ctx.arc(0, 0, 26, 0, 2 * Math.PI)
    ctx.stroke()
  }
  return ctx.getImageData(0, 0, 64, 64)
}

export function registerTrafficImages(
  map: Registry,
  palette: VisionPalette,
  live: boolean,
  rasterize = draw,
) {
  const icons: Icon[] = live ? [COUNT_SHIELD, ...decisionRings] : [COUNT_SHIELD]
  let drawing = false
  function restore() {
    // Adding an image can itself emit styledata.
    if (drawing) return
    drawing = true
    try {
      for (const icon of icons) {
        const id = imageId(icon, palette)
        if (map.hasImage(id)) continue
        const pixels = rasterize(icon, palette)
        if (pixels) map.addImage(id, pixels, { pixelRatio: 2 })
      }
    } finally {
      drawing = false
    }
  }
  restore()
  map.on("styledata", restore)
  return () => {
    map.off("styledata", restore)
  }
}
