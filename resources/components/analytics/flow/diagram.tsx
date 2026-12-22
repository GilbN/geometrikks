import { Fragment, memo, useId, useState, useMemo, type CSSProperties } from "react"
import { formatLogCount } from "../chart-utils"
import { useTheme } from "@/components/theme-provider"
import { CountryFlag } from "@/components/country-flag"
import { HostIcon } from "@/components/host-icon"
import { formatNumber } from "@/lib/api"
import { statusColor, visionPalette } from "@/lib/color-vision"
import { countryDisplayName } from "@/lib/country-flags"
import type { TrafficFlowCell } from "@/generated/api/types.gen"
import type { Dimension } from "@/lib/analytics-search"
import { icons, labels } from "./controls"
import { hostLabels, columnGroups, share, sum, type Key, type Pins } from "./model"
import { useBandWidth } from "./waves"
import { useMotion } from "./motion"
import "./diagram.css"

const meanings = {
  "2xx": "Success",
  "3xx": "Redirect",
  "4xx": "Client error",
  "5xx": "Server error",
  other: "Other statuses",
}
export function label(axis: Dimension, key: Key, short = false) {
  if (key === null) return "Other"
  if (axis === "country" && !short) return countryDisplayName(String(key)) ?? String(key)
  if (axis === "asn") return "AS" + key
  if (axis === "status") {
    if (key === "other") return short ? "Other" : "Other statuses"
    if (!short) return key + " " + meanings[key as TrafficFlowCell["status"]]
  }
  return String(key) || "(empty)"
}

export function hasGlyph(axis: Dimension, compact: boolean) {
  return axis !== "status" && !(compact && axis === "asn")
}

export function Glyph({
  axis,
  value,
  compact = false,
  large = false,
}: {
  axis: Dimension
  value: Key
  compact?: boolean
  large?: boolean
}) {
  const Icon = icons[axis]
  if (!hasGlyph(axis, compact)) return null
  if (value !== null && axis === "host")
    return (
      <HostIcon
        host={String(value)}
        size={compact ? 20 : large ? 29 : 24}
        className="leading-[normal]"
      />
    )
  if (value !== null && axis === "country")
    return <CountryFlag code={String(value)} className={large ? "h-[15px] w-5" : undefined} />
  return (
    <span className="grid size-6 shrink-0 place-items-center rounded-md bg-muted">
      <Icon size={15} aria-hidden />
    </span>
  )
}

const sourceColors = ["#6683f6", "#29bcad", "#a78bfa", "#ffb156", "#e577a7"]
const hostColors = ["#7785ff", "#28c4b8", "#ac85ff", "#f9ac49", "#e577a7"]
const serverColors = ["#3dcbb7", "#849bff", "#e6a05b", "#af91ff", "#e577a7"]
const chartColors = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-4)",
  "var(--chart-3)",
  "var(--chart-5)",
]

function column(
  axis: Dimension,
  cells: TrafficFlowCell[],
  selected: ReadonlySet<TrafficFlowCell>,
  pins: Pins,
  themed: boolean,
  darkOther: string | undefined,
) {
  const palette = themed
    ? chartColors
    : axis === "host"
      ? hostColors
      : axis === "server"
        ? serverColors
        : sourceColors
  return columnGroups(cells, selected, axis, pins).map(({ key, cells, ...counts }, index) => ({
    key,
    axis,
    cells,
    ...counts,
    earlyBlend: key === null && !!darkOther,
    color:
      axis === "status"
        ? statusColor(cells[0].status)
        : key === null
          ? (darkOther ?? "var(--muted-foreground)")
          : palette[index],
    name: label(axis, key),
    id: JSON.stringify([axis, key]),
  }))
}
type Column = ReturnType<typeof column>
function arrange(nodes: Column, scale: number, height: number, min: number) {
  const room = nodes.map((node) => Math.max(min, node.hits * scale + 11))
  const extra = (height - 4 - room.reduce((a, b) => a + b, 0)) / nodes.length
  let offset = 2
  return nodes.map((node, index) => {
    const center = offset + (room[index] + extra) / 2
    offset += room[index] + extra
    const size = node.hits * scale
    return { ...node, center, y: center - size / 2 }
  })
}

type Track = ReturnType<typeof arrange>
function bands(left: Track, right: Track, scale: number) {
  const offsets = right.map((node) => node.y)
  return left.flatMap((from) => {
    let start = from.y
    return right.flatMap((to, index) => {
      // Retain routes from the interval so they can shrink to zero and grow back.
      if (!from.cells.some((cell) => cell[to.axis] === to.key)) return []
      const hits = sum(from.matching.filter((cell) => cell[to.axis] === to.key))
      const end = offsets[index]
      const width = hits * scale
      const band = {
        id: from.id + to.id,
        from,
        to,
        hits,
        start,
        end,
        thickness: width,
      }
      start += width
      offsets[index] += width
      return [band]
    })
  })
}

function HostNumber({ number }: { number: number }) {
  return (
    <span className="grid size-5 shrink-0 place-items-center rounded-md bg-muted text-xs font-medium">
      {number}
    </span>
  )
}

function HostLabel({ name }: { name: string }) {
  if (name.length <= 5) return name
  return (
    <span className="flex">
      <span className="truncate">{name.slice(0, -3)}</span>
      <span className="shrink-0">{name.slice(-3)}</span>
    </span>
  )
}

// Only test gaps. Direct taps belong to the painted path, even where bands cross.
// Transform the animated paths into screen pixels before widening the search.
function nearestBand(svg: SVGSVGElement, links: ReturnType<typeof bands>, x: number, y: number) {
  const transform = svg.getScreenCTM()
  const context = document.createElement("canvas").getContext("2d")
  if (!transform || !context) return
  const paths = svg.querySelectorAll(".flow-band")
  const targets = links.flatMap((band, index) => {
    if (!band.hits || band.thickness >= 24) return []
    const path = new Path2D()
    path.addPath(new Path2D(paths[index].getAttribute("d") ?? ""), transform)
    return [{ band, path }]
  })
  for (let radius = 1; radius <= 12; radius++) {
    context.lineWidth = radius * 2
    const match = targets.find(({ path }) => context.isPointInStroke(path, x, y))
    if (match) return match.band
  }
}

export const threeColumns = "min(21%,171px) 1fr min(25%,204px) 1fr min(21%,171px)"

export function diagramGrid(narrow: boolean, count: number) {
  return {
    height: count >= 5 ? (narrow ? 344 : 391) : count >= 3 ? 288 : 198,
    gridTemplateColumns: narrow ? "min(34%,135px) 1fr min(34%,135px)" : threeColumns,
  }
}

export function Diagram({
  waves,
  compact,
  reduced,
  axes,
  side,
  cells,
  rows,
  total,
  pick,
  pins,
}: {
  waves: boolean
  compact: boolean
  reduced: boolean
  axes: Dimension[]
  side: number
  cells: TrafficFlowCell[]
  rows: TrafficFlowCell[]
  total: number
  pick: (patch: Pins) => void
  pins: Pins
}) {
  const [measure, width] = useBandWidth(waves)
  const [active, setActive] = useState<string | null>(null)
  const [focusedEnds, setFocusedEnds] = useState<string[]>([])
  const outerPadding = compact ? 5 : 4
  const { colorVision, resolvedTheme, paletteTheme } = useTheme()
  const themed = colorVision !== "standard" || resolvedTheme === "light" || !!paletteTheme
  // Sky blue can match 2xx in the colorblind palette or 3xx in a custom palette.
  const { customTheme } = visionPalette(colorVision, paletteTheme, resolvedTheme)
  const darkOther =
    resolvedTheme === "light"
      ? undefined
      : colorVision === "colorblind" || customTheme
        ? "var(--status-neutral)"
        : "#79c6ff"
  const { tracks, links, grid, hosts } = useMemo(() => {
    const selected = new Set(rows)
    const columns = axes.map((axis) => column(axis, cells, selected, pins, themed, darkOther))
    const count = Math.max(...columns.map((nodes) => nodes.length))
    const min = compact ? 48 : axes.includes("asn") ? 56 : 49
    const grid = diagramGrid(axes.length === 2, count)
    const { height } = grid
    // All columns need the same scale. Leave enough room for the smallest labels to be tapped.
    let space = Math.min(height * 0.62, 236)
    while (
      space > 1 &&
      columns.some(
        (nodes) =>
          nodes.reduce((used, node) => used + Math.max(min, (node.hits * space) / total + 11), 0) >
          height - 4,
      )
    )
      space--
    const scale = space / total
    const tracks = columns.map((nodes) => arrange(nodes, scale, height, min))
    const links = tracks.slice(1).map((right, index) => bands(tracks[index], right, scale))
    const hosts =
      compact && axes.includes("host")
        ? hostLabels(
            tracks[axes.indexOf("host")].flatMap(({ key }) =>
              typeof key === "string" ? [key] : [],
            ),
          )
        : undefined
    return { tracks, links, grid, hosts }
  }, [axes, cells, compact, darkOther, pins, rows, themed, total])
  const selectBand = ({ from, to, hits }: ReturnType<typeof bands>[number]) => {
    if (!hits) return
    setActive(null)
    pick({ [from.axis]: from.key, [to.axis]: to.key })
  }
  const { height } = grid
  const detail = Object.values(pins).some((key) => key !== undefined)
  const chart = useMotion({
    tracks,
    links,
    layout: [side, height, ...axes].join(","),
    side,
    width,
    height,
    detail,
    active,
    reduced,
  })
  const diagram = (
    <div
      ref={chart}
      aria-label="Request flow"
      role="group"
      className="flow-chart grid items-stretch"
      style={grid}
    >
      {tracks.map((track, index) => (
        <Fragment key={axes[index]}>
          <div className="relative min-w-0">
            {track.map((node) => {
              const { axis, key, name, hits, count, color, id } = node
              const org =
                axis === "asn" && node.cells.find((cell) => cell.organization)?.organization
              const number =
                hosts && axis === "host" && typeof key === "string" ? hosts.key.indexOf(key) + 1 : 0
              const display =
                hosts && axis === "host" && typeof key === "string" && key ? (
                  <HostLabel name={hosts.labels.get(key) ?? key} />
                ) : (
                  label(axis, key, compact)
                )
              const info =
                labels[axis] +
                " " +
                name +
                (org ? ", " + org : "") +
                ", " +
                formatNumber(count) +
                " requests" +
                (hits ? ", " + share(hits, total) : count ? " if selected" : "")
              return (
                <button
                  key={id}
                  aria-label={info}
                  title={info}
                  aria-pressed={pins[axis] === key}
                  disabled={!count}
                  data-dim={!hits}
                  data-active={active === id}
                  data-band-end={focusedEnds.includes(id)}
                  className="flow-node absolute flex w-full -translate-y-1/2 items-center rounded-md text-left focus-visible:ring-2 focus-visible:ring-ring"
                  style={
                    {
                      "--flow-tone": color,
                      height: org && !compact ? 54 : 44,
                      paddingLeft: index ? (compact ? 10 : 15) : outerPadding,
                      paddingRight: index === axes.length - 1 ? outerPadding : compact ? 10 : 14,
                      gap: compact ? 6 : 8,
                      fontSize: compact ? 12 : 14,
                    } as CSSProperties
                  }
                  onPointerMove={(event) => {
                    if (event.pointerType === "mouse") setActive(id)
                  }}
                  onPointerLeave={() => setActive(null)}
                  onFocus={(event) => {
                    if (event.currentTarget.matches(":focus-visible")) setActive(id)
                  }}
                  onBlur={() => setActive(null)}
                  onClick={() => {
                    setActive(null)
                    pick({ [axis]: pins[axis] === key ? undefined : key })
                  }}
                >
                  {number ? (
                    <HostNumber number={number} />
                  ) : (
                    <Glyph axis={axis} value={key} compact={compact} large={!compact} />
                  )}
                  <span className="@container min-w-0 flex-1 leading-[1.32]">
                    <span
                      className="block truncate font-medium tracking-[-0.02em]"
                      style={
                        axis === "status" && key !== "other"
                          ? { color: `var(--status-${key}-text)` }
                          : undefined
                      }
                    >
                      {display}
                    </span>
                    {!compact && org && (
                      <span className="block truncate text-[11px] text-muted-foreground">
                        {org}
                      </span>
                    )}
                    <span className="flex w-fit max-w-full min-w-[min(100%,94px)] items-baseline justify-between gap-1 text-muted-foreground">
                      <span className="flow-count truncate" style={{ fontSize: compact ? 12 : 13 }}>
                        {compact && count >= 100000 ? formatLogCount(count) : formatNumber(count)}
                      </span>
                      {!compact && hits > 0 && (
                        <span className="hidden shrink-0 text-xs @min-[118px]:block">
                          {share(hits, total)}
                        </span>
                      )}
                    </span>
                  </span>
                </button>
              )
            })}
          </div>
          {index < tracks.length - 1 && (
            <div
              ref={index === 0 ? measure : undefined}
              className="relative isolate min-w-0 overflow-clip"
            >
              <svg
                className="traffic-flow-bands absolute inset-0"
                style={{ "--flow-height": height + "px" } as CSSProperties}
                viewBox={`0 0 100 ${height}`}
                preserveAspectRatio="none"
                onClick={(event) => {
                  if (
                    !compact ||
                    event.target !== event.currentTarget ||
                    !window.matchMedia("(pointer: coarse)").matches
                  )
                    return
                  const hit = nearestBand(
                    event.currentTarget,
                    links[index],
                    event.clientX,
                    event.clientY,
                  )
                  if (hit) selectBand(hit)
                }}
              >
                {links[index].map((band) => (
                  <Band
                    key={band.id}
                    band={band}
                    select={() => selectBand(band)}
                    setActive={setActive}
                    setFocusedEnds={setFocusedEnds}
                  />
                ))}
              </svg>
              {waves && (
                <canvas
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 size-full mix-blend-overlay"
                />
              )}
            </div>
          )}
        </Fragment>
      ))}
    </div>
  )
  if (!hosts?.key.length) return diagram
  return (
    <>
      {diagram}
      <ol aria-label="Host names" className="space-y-1.5 text-xs">
        {hosts.key.map((host, index) => (
          <li key={host} className="flex items-start gap-2 wrap-anywhere">
            <HostNumber number={index + 1} />
            <span className="py-0.5">{host}</span>
          </li>
        ))}
      </ol>
    </>
  )
}

function Band({
  band,
  select,
  setActive,
  setFocusedEnds,
}: {
  band: ReturnType<typeof bands>[number]
  select: () => void
  setActive: (id: string | null) => void
  setFocusedEnds: (ids: string[]) => void
}) {
  const gradient = useId()
  const { id, from, to, hits } = band
  const description = hits
    ? from.name + " to " + to.name + ", " + formatNumber(hits) + " requests"
    : undefined
  return (
    <g>
      <Gradient id={gradient} from={from.color} to={to.color} earlyBlend={from.earlyBlend} />
      <path
        fill={`url(#${gradient})`}
        role={hits ? "button" : undefined}
        tabIndex={hits ? 0 : undefined}
        aria-hidden={!hits}
        pointerEvents={hits ? undefined : "none"}
        aria-label={hits ? description : undefined}
        className="flow-band cursor-pointer"
        onClick={select}
        onPointerMove={(event) => {
          if (event.pointerType === "mouse") setActive(id)
        }}
        onPointerLeave={() => setActive(null)}
        onFocus={(event) => {
          setFocusedEnds([from.id, to.id])
          if (event.currentTarget.matches(":focus-visible")) setActive(id)
        }}
        onBlur={() => {
          setFocusedEnds([])
          setActive(null)
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault()
            select()
          }
        }}
      >
        {hits > 0 && <title>{description}</title>}
      </path>
    </g>
  )
}

const Gradient = memo(function Gradient({
  id,
  from,
  to,
  earlyBlend,
}: {
  id: string
  from: string
  to: string
  earlyBlend: boolean
}) {
  return (
    <defs>
      <linearGradient id={id}>
        <stop stopColor={from} stopOpacity=".96" />
        <stop
          offset={earlyBlend ? ".18" : ".46"}
          stopColor={from}
          stopOpacity={earlyBlend ? ".94" : ".8"}
        />
        <stop offset=".96" stopColor={to} stopOpacity=".96" />
        <stop offset="1" stopColor={to} />
      </linearGradient>
    </defs>
  )
})
