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

function paint(path: SVGPathElement, position: Position) {
  const { start, end, thickness } = position
  // A filled hairline avoids stroking both sides of a subpixel path.
  const pad = thickness > 0 && thickness < 1 ? (1 - thickness) * 0.375 : 0
  const startY = start - pad
  const endY = end - pad
  const width = thickness + 2 * pad
  const d = `M-1 ${startY} C47 ${startY} 53 ${endY} 101 ${endY} v${width} C53 ${endY + width} 47 ${startY + width} -1 ${startY + width} Z`
  path.setAttribute("d", d)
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
  const from = changed ? (previous?.current ?? empty()) : previous.from
  const entering = !last && !reduced
  if (entering) {
    for (const node of tracks.flat()) from.nodes.set(node.id, node.center)
  }
  return {
    layout,
    key,
    hover,
    detail,
    moving: changed || previous.moving,
    fading: fading || previous.fading,
    start: !previous && !entering ? -Infinity : changed ? now : previous.start,
    from,
    current: changed ? empty() : previous.current,
    fade: !previous ? -Infinity : fading ? now : previous.fade,
    tones: fading ? new Map(previous?.current.bands) : previous.tones,
  }
}

function ribbon(state: Scene, band: Band, path: SVGPathElement, incoming: boolean) {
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
      const clip = !moving && current ? current.clip : paint(path, position)
      const visibility =
        !moving && current ? current.visibility : mix(origin.visibility, band.hits ? 1 : 0, t)
      const shade = mix(tone?.opacity ?? opacity, opacity, f)
      const light = mix(tone?.light ?? 0, lit ? 1 : 0, f)
      const alpha = shade * visibility
      if (!current || current.visibility * current.opacity !== alpha)
        path.setAttribute("opacity", String(alpha))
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
    // Match nodes and paths in render order, even when a filter hides a route.
    const buttons = root.querySelectorAll<HTMLElement>(".flow-node")
    const paths = root.querySelectorAll<SVGPathElement>(".flow-band")
    const canvases = root.querySelectorAll("canvas")
    const nodes = tracks.flat()
    let index = 0
    const pairs = links.map((pair, i) => ({
      layer: canvases[i] && waveLayer(canvases[i], width, height),
      routes: pair.map((band) => ribbon(state, band, paths[index++], side + i === 0)),
    }))
    const hasWaves = pairs.some((pair) => pair.layer)
    let frame = 0
    function draw(stamp: number) {
      const time = Math.max(now, stamp)
      const t = progress((time - state.start) / duration)
      // A cached chart can switch to its measured narrow layout before the first frame.
      if (scene.current || t > 0) scene.current = state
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
