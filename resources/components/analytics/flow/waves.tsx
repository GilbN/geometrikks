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

const layers = 32
const bow = 13.4
const crest = Array.from({ length: layers }, (_, i) => {
  const level = (i + 0.5) / layers
  const back = sample(tail, level)
  const front = sample(head, level)
  return (
    <path
      key={i}
      d={`M${back - bow} -100 Q${back + bow} 0 ${back - bow} 100 H${front - bow} Q${front + bow} 0 ${front - bow} -100Z`}
      fillOpacity={1 / (layers - i)}
      fill={tint(level)}
    />
  )
})

export function WaveShapes({ id }: { id: string }) {
  return (
    <defs>
      <g id={id}>{crest}</g>
      <linearGradient id={id + "-fade"}>
        {[...tail, ...head.slice(0, -1).reverse()].map(([level, position]) => (
          <stop
            key={position}
            offset={(position + 59) / 80}
            stopColor={tint(level)}
            stopOpacity={level}
          />
        ))}
      </linearGradient>
      <rect id={id + "-thin"} x="-59" y="-100" width="80" height="200" fill={`url(#${id}-fade)`} />
    </defs>
  )
}

function hash(key: string) {
  let value = 0
  for (const char of key) value = (Math.imul(value, 37) + char.charCodeAt(0)) >>> 0
  return value
}

type WaveProps = {
  shape: string
  clip: string
  middle: string
  outer: string
  incoming: boolean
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
  middle,
  outer,
  incoming,
  start,
  end,
  thickness,
  width,
  opacity,
  highlighted,
}: WaveProps) {
  // Waves leaving the middle column follow the incoming waves by about one crossing.
  const stagger = hash(outer) % 3
  const phase =
    (hash(middle) % 4416) + 2400 * (incoming ? stagger * 0.067 : -0.96 - stagger * 0.052)
  // The viewBox spans 100 units horizontally. Compute tilt in pixels before mapping it back.
  const dy = end - start
  const height = Math.hypot(0.56 * thickness, 0.55 * dy, 9)
  const tilt = (0.42 * dy) / (width ** 2 + dy ** 2 + thickness ** 2)
  const shear = -tilt * height
  const rise = ((1 - tilt * dy) * height) / 100
  const thin = width * (bow / 100) * (thickness / (2 * height)) ** 2 < 1.45
  const strength = Math.max(0, Math.min(1, (thickness - 1.25) / 7.75))
  // Clip the blending layer itself. Clipping its child makes the browser repaint the full wave.
  return (
    <g
      aria-hidden="true"
      pointerEvents="none"
      clipPath={`url(#${clip})`}
      className="flow-light"
      style={{ mixBlendMode: "overlay" }}
      opacity={highlighted ? 0.62 : opacity * 0.43 * strength}
    >
      <g
        className="flow-projection"
        style={{ transform: `matrix(1,${dy / 100},${shear},${rise},0,${start + thickness / 2})` }}
      >
        {strength > 0 && (
          <use
            href={"#" + shape + (thin ? "-thin" : "")}
            className="flow-crest"
            style={{ animationDelay: `${-(phase + 4416)}ms` }}
          />
        )}
      </g>
    </g>
  )
}
