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
const layers = 28
const crest = Array.from({ length: layers }, (_, i) => {
  const level = (i + 0.5) / layers
  const spread = Math.pow(-Math.log(level), 0.6)
  const back = -22 * spread
  const front = 7 * spread
  return (
    <path
      key={i}
      d={`M${back - 13} -100 Q${back + 13} 0 ${back - 13} 100 H${front - 13} Q${front + 13} 0 ${front - 13} -100Z`}
      fillOpacity={1 / (layers - i)}
      fill={level > 0.9 ? "#ddf7ff" : level > 0.6 ? "#bde7ff" : "#a4d2ff"}
    />
  )
})

export function WaveShapes({ id }: { id: string }) {
  return (
    <defs>
      <g id={id}>{crest}</g>
      <linearGradient id={id + "-fade"}>
        <stop stopColor="#a4d2ff" stopOpacity="0" />
        <stop offset="0.44" stopColor="#a4d2ff" stopOpacity="0.4" />
        <stop offset="0.69" stopColor="#bde7ff" stopOpacity="0.9" />
        <stop offset="0.74" stopColor="#ddf7ff" />
        <stop offset="0.81" stopColor="#bde7ff" stopOpacity="0.48" />
        <stop offset="1" stopColor="#a4d2ff" stopOpacity="0" />
      </linearGradient>
      <rect id={id + "-thin"} x="-59" y="-100" width="80" height="200" fill={`url(#${id}-fade)`} />
    </defs>
  )
}

function phase(key: string) {
  let value = 0
  for (const char of key) value = (Math.imul(value, 31) + char.charCodeAt(0)) >>> 0
  return value % 4416
}

type WaveProps = {
  shape: string
  clip: string
  route: string
  start: number
  end: number
  thickness: number
  width: number
  opacity: number
  highlighted: boolean
}

export function Wave({
  shape,
  clip,
  route,
  start,
  end,
  thickness,
  width,
  opacity,
  highlighted,
}: WaveProps) {
  // The viewBox spans 100 units horizontally. Compute tilt in pixels before mapping it back.
  const dy = end - start
  const height = Math.hypot(0.56 * thickness, 0.55 * dy, 9)
  const tilt = (0.42 * dy) / (width ** 2 + dy ** 2 + thickness ** 2)
  const shear = -tilt * height
  const rise = ((1 - tilt * dy) * height) / 100
  const thin = width * 0.13 * (thickness / (2 * height)) ** 2 < 1.45
  const strength = Math.max(0, Math.min(1, (thickness - 1.25) / 7.75))
  // Clip the blending layer itself. Clipping its child makes the browser repaint the full wave.
  return (
    <g
      aria-hidden="true"
      pointerEvents="none"
      clipPath={`url(#${clip})`}
      style={{ mixBlendMode: "overlay" }}
      opacity={highlighted ? 0.62 : opacity * 0.46 * strength}
    >
      <g
        className="flow-projection"
        style={{ transform: `matrix(1,${dy / 100},${shear},${rise},0,${start + thickness / 2})` }}
      >
        {strength > 0 && (
          <use
            href={"#" + shape + (thin ? "-thin" : "")}
            className="flow-crest"
            style={{ animationDelay: `-${phase(route)}ms` }}
          />
        )}
      </g>
    </g>
  )
}
