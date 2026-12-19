import { useLayoutEffect, useRef } from "react"
import { waveLayer, wavePhase, type Painted } from "./waves"

type Position = { start: number; end: number; thickness: number }
type Node = { id: string; center: number }
type Band = Position & { id: string; from: Node; to: Node; hits: number }
type Frame = { nodes: Map<string, number>; bands: Map<string, Painted> }

function progress(time: number) {
  const t = Math.min(1, Math.max(0, time))
  return t * t * t * (10 + t * (6 * t - 15))
}

function mix(a: number, b: number, t: number) {
  return t === 1 ? b : a + (b - a) * t
}

function outline(band: Position, inset = 0) {
  const a = band.start + inset
  const b = band.end + inset
  return `M-1 ${a} C47 ${a} 53 ${b} 101 ${b}`
}

function paint(path: SVGPathElement, edge: SVGPathElement, position: Position) {
  const { start, end, thickness: w } = position
  // A filled hairline avoids stroking both sides of a subpixel path.
  const inset = w > 0 && w < 1 ? (1 - w) * 0.375 : -0.375 * Math.min(1, Math.max(0, w - 4))
  const d = `${outline(position, -inset)} v${w + 2 * inset} C53 ${end + w + inset} 47 ${start + w + inset} -1 ${start + w + inset} Z`
  path.setAttribute("d", d)
  if (w > 6) {
    const inset = Math.min(0.08 * w, 0.02 * w + 0.4)
    edge.setAttribute("d", outline(position, inset) + outline(position, w - inset))
  } else if (edge.hasAttribute("d")) edge.removeAttribute("d")
  return new Path2D(d)
}

type Scene = {
  layout: string
  key: string
  start: number
  from: Frame
  current: Frame
  hover: string | null
  detail: boolean
  fade: number
  tones: Map<string, Painted>
  moving: boolean
  fading: boolean
}

type Motion = {
  tracks: Node[][]
  links: Band[][]
  layout: string
  side: number
  width: number
  height: number
  detail: boolean
  active: string | null
  reduced: boolean
}

const duration = 820
const hoverDuration = 160

function touches(band: Band, active: string | null) {
  return active === band.id || active === band.from.id || active === band.to.id
}

function prepare(last: Scene | null, options: Motion, now: number): Scene {
  const { tracks, links, layout, active, detail, reduced } = options
  const bands = links.flat()
  const hover = active && bands.some((band) => band.hits && touches(band, active)) ? active : null
  // Polling can supply new objects with the same coordinates mid-animation.
  const key = JSON.stringify([
    tracks.flat().map((node) => [node.id, node.center]),
    bands.map((band) => [band.id, band.start, band.end, band.thickness]),
  ])
  const previous = last?.layout === layout && !reduced ? last : null
  const changed = previous?.key !== key
  const fading = changed || previous?.hover !== hover || previous?.detail !== detail
  const empty = (): Frame => ({ nodes: new Map(), bands: new Map() })
  return {
    layout,
    key,
    hover,
    detail,
    moving: changed || previous.moving,
    fading: fading || previous.fading,
    start: !previous ? -Infinity : changed ? now : previous.start,
    from: changed ? (previous?.current ?? empty()) : previous.from,
    current: changed ? empty() : previous.current,
    fade: !previous ? -Infinity : fading ? now : previous.fade,
    tones: fading ? new Map(previous?.current.bands) : previous.tones,
  }
}

function ribbon(
  state: Scene,
  band: Band,
  path: SVGPathElement,
  edge: SVGPathElement,
  incoming: boolean,
) {
  const { id, from, to, thickness } = band
  const origin = state.from.bands.get(id) ?? {
    start: state.from.nodes.get(from.id) ?? band.start,
    end: state.from.nodes.get(to.id) ?? band.end,
    thickness: 0,
    visibility: 0,
  }
  const lit = band.hits > 0 && touches(band, state.hover)
  const base = (state.detail ? 0.9 : 0.79) - (thickness > 42 ? 0.035 : 0)
  const opacity = state.hover ? (lit ? 1 : 0.12) : base
  const tone = state.tones.get(id)
  const phase = wavePhase(incoming ? to.id : from.id, incoming ? from.id : to.id, incoming)
  let current = state.current.bands.get(id) ?? state.from.bands.get(id)
  return (layer: ReturnType<typeof waveLayer>, time: number, t: number, f: number) => {
    if ((state.moving && t > 0) || state.fading || !current) {
      const moving = state.moving && t > 0
      const position =
        !moving && current
          ? current
          : {
              start: mix(origin.start, band.start, t),
              end: mix(origin.end, band.end, t),
              thickness: mix(origin.thickness, thickness, t),
            }
      const clip = !moving && current ? current.clip : paint(path, edge, position)
      const visibility =
        !moving && current ? current.visibility : mix(origin.visibility, band.hits ? 1 : 0, t)
      const shade = mix(tone?.opacity ?? opacity, opacity, f)
      const light = mix(tone?.light ?? 0, lit ? 1 : 0, f)
      const alpha = shade * visibility
      if (!current || current.visibility * current.opacity !== alpha)
        path.setAttribute("opacity", String(alpha))
      if (position.thickness > 6)
        edge.setAttribute(
          "opacity",
          String(alpha * 0.12 * Math.min(1, (position.thickness - 6) / 3)),
        )
      current = { ...position, clip, visibility, opacity: shade, light }
    }
    if (state.moving || state.fading) state.current.bands.set(id, current)
    if (layer && current.visibility > 0 && current.thickness > 0) layer.draw(current, time + phase)
  }
}

export function useMotion(options: Motion) {
  const chart = useRef<HTMLDivElement>(null)
  const scene = useRef<Scene | null>(null)
  useLayoutEffect(() => {
    const root = chart.current
    if (!root) return
    const { tracks, links, side, width, height } = options
    const now = performance.now()
    const state = prepare(scene.current, options, now)
    scene.current = state
    // Keep the DOM order in sync with tracks and links. Each route has one band and one edge.
    const buttons = root.querySelectorAll<HTMLElement>(".flow-node")
    const paths = root.querySelectorAll<SVGPathElement>(".flow-band")
    const edges = root.querySelectorAll<SVGPathElement>(".flow-edge")
    const canvases = root.querySelectorAll("canvas")
    const nodes = tracks.flat()
    let index = 0
    const pairs = links.map((pair, i) => ({
      layer: canvases[i] && waveLayer(canvases[i], width, height),
      routes: pair.map((band) => {
        const n = index++
        return ribbon(state, band, paths[n], edges[n], side + i === 0)
      }),
    }))
    const hasWaves = pairs.some((pair) => pair.layer)
    let frame = 0
    function draw(stamp: number) {
      const time = Math.max(now, stamp)
      const t = progress((time - state.start) / duration)
      const f = progress((time - state.fade) / hoverDuration)
      if (state.moving)
        nodes.forEach((node, i) => {
          const center = mix(state.from.nodes.get(node.id) ?? node.center, node.center, t)
          state.current.nodes.set(node.id, center)
          buttons[i].style.top = center + "px"
        })
      for (const { layer, routes } of pairs) {
        layer?.clear()
        for (const route of routes) route(layer, time, t, f)
      }
      if (t === 1 && state.moving) {
        state.moving = false
        state.from.nodes.clear()
        state.from.bands.clear()
      }
      if (f === 1 && state.fading) {
        state.fading = false
        state.tones.clear()
      }
      if (state.moving || state.fading || hasWaves) frame = requestAnimationFrame(draw)
    }
    draw(now)
    return () => cancelAnimationFrame(frame)
  })
  return chart
}
