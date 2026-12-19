import { Fragment, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react"
import { formatLogCount } from "../chart-utils"
import { useTheme } from "@/components/theme-provider"
import { CountryFlag } from "@/components/country-flag"
import { HostIcon } from "@/components/host-icon"
import { formatNumber } from "@/lib/api"
import { isValidIp } from "@/lib/crowdsec"
import { statusColor } from "@/lib/color-vision"
import { countryDisplayName } from "@/lib/country-flags"
import type { TrafficFlowCell } from "@/generated/api/types.gen"
import type { Dimension } from "@/lib/analytics-search"
import { icons, labels } from "./controls"
import { groups, share, sum, type Key, type Pins } from "./model"
import { useBandWidth, Wave, WaveShapes } from "./waves"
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

export function Glyph({
  axis,
  value,
  compact = false,
}: {
  axis: Dimension
  value: Key
  compact?: boolean
}) {
  const Icon = icons[axis]
  if (axis === "status" || (compact && axis === "asn")) return null
  if (value !== null && axis === "host")
    return <HostIcon host={String(value)} size={compact ? 20 : 24} className="leading-[normal]" />
  if (value !== null && axis === "country") return <CountryFlag code={String(value)} />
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

function column(axis: Dimension, rows: TrafficFlowCell[], themed: boolean) {
  const palette = themed
    ? chartColors
    : axis === "host"
      ? hostColors
      : axis === "server"
        ? serverColors
        : sourceColors
  return groups(rows, axis).map(({ key, hits, cells }, index) => ({
    key,
    axis,
    hits,
    cells,
    color:
      axis === "status"
        ? statusColor(cells[0].status)
        : key === null
          ? "var(--muted-foreground)"
          : palette[index],
    name: label(axis, key),
    id: JSON.stringify([axis, key]),
  }))
}
type Column = ReturnType<typeof column>
function arrange(nodes: Column, scale: number, height: number, min: number) {
  const room = nodes.map((node) => Math.max(min, node.hits * scale + 10))
  const extra = (height - room.reduce((a, b) => a + b, 0)) / nodes.length
  let offset = 0
  return nodes.map((node, index) => {
    const center = offset + (room[index] + extra) / 2
    offset += room[index] + extra
    const size = node.hits * scale
    return { ...node, center, size, y: center - size / 2 }
  })
}

type Track = ReturnType<typeof arrange>
function bands(left: Track, right: Track, scale: number) {
  const offsets = right.map((node) => node.y)
  return left.flatMap((from) => {
    let start = from.y
    return right.flatMap((to, index) => {
      const hits = sum(from.cells.filter((cell) => cell[to.axis] === to.key))
      if (!hits) return []
      const end = offsets[index]
      const width = hits * scale
      const path = `M0 ${start} C47 ${start} 53 ${end} 100 ${end} v${width} C53 ${end + width} 47 ${start + width} 0 ${start + width} Z`
      const band = { id: from.id + to.id, from, to, hits, path, start, end, thickness: width }
      start += width
      offsets[index] += width
      return [band]
    })
  })
}

export function Diagram({
  waves,
  axes,
  rows,
  total,
  pick,
  pins,
}: {
  waves: boolean
  axes: Dimension[]
  rows: TrafficFlowCell[]
  total: number
  pick: (patch: Pins) => void
  pins: Pins
}) {
  const prefix = useId()
  const [measure, width] = useBandWidth(waves)
  const chart = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const root = chart.current
    if (!root) return
    // A change in rank can reinsert a keyed SVG group, restarting its animations.
    // Resolve this layout before saving its coordinates for the next @starting-style.
    for (const effect of root.getAnimations({ subtree: true })) {
      if (effect instanceof CSSAnimation && effect.animationName.includes("flow-wave"))
        effect.startTime = 0
    }
    for (const element of root.querySelectorAll<HTMLElement | SVGElement>(
      ".flow-node, .flow-rail, .flow-contour, .flow-projection",
    )) {
      const path = element.getAttribute("d")
      const { style } = element
      style.setProperty(
        "--flow-from",
        path ? `path("${path}")` : style.top || style.height || style.transform,
      )
    }
  }, [rows, width])
  const [active, setActive] = useState<string | null>(null)
  const compact = axes.length === 2
  const outerPadding = compact ? 6 : 8
  const { colorVision, resolvedTheme, paletteTheme } = useTheme()
  const themed = colorVision !== "standard" || resolvedTheme === "light" || !!paletteTheme
  const columns = axes.map((axis) => column(axis, rows, themed))
  const count = Math.max(...columns.map((nodes) => nodes.length))
  const min = !compact && axes.includes("asn") ? 56 : 46
  const height = Math.max(count * min + 12, count >= 5 ? 314 : count >= 3 ? 266 : 198)
  // All columns need the same scale. Leave enough room for the smallest labels to be tapped.
  let space = Math.min(height * 0.76, 204)
  while (
    space > 1 &&
    columns.some(
      (nodes) =>
        nodes.reduce((used, node) => used + Math.max(min, (node.hits * space) / total + 10), 0) >
        height,
    )
  )
    space--
  const scale = space / total
  const tracks = columns.map((nodes) => arrange(nodes, scale, height, min))
  const links = tracks.slice(1).map((right, index) => bands(tracks[index], right, scale))
  const highlight =
    tracks.some((track) => track.some((node) => node.id === active)) ||
    links.some((pair) => pair.some((band) => band.id === active))
  return (
    <div
      ref={chart}
      aria-label="Request flow"
      role="group"
      className="flow-chart grid items-stretch"
      style={{
        height,
        gridTemplateColumns: compact
          ? "min(34%,135px) 1fr min(34%,135px)"
          : "min(21%,180px) 1fr min(24%,210px) 1fr min(21%,180px)",
      }}
    >
      {tracks.map((track, index) => (
        <Fragment key={axes[index]}>
          <div className="relative min-w-0">
            {track.map((node) => {
              const { axis, key, name, hits, color, id } = node
              const org =
                axis === "asn" && node.cells.find((cell) => cell.organization)?.organization
              const shortHost =
                compact &&
                axis === "host" &&
                typeof key === "string" &&
                !key.includes(":") &&
                !isValidIp(key)
                  ? key.split(".")[0]
                  : undefined
              const display =
                shortHost &&
                !track.some((peer) => peer !== node && peer.name.split(".")[0] === shortHost)
                  ? shortHost
                  : label(axis, key, compact)
              const info =
                labels[axis] +
                " " +
                name +
                (org ? ", " + org : "") +
                ", " +
                formatNumber(hits) +
                " requests, " +
                share(hits, total)
              return (
                <button
                  key={id}
                  aria-label={info}
                  title={info}
                  aria-pressed={pins[axis] === key}
                  className="flow-node absolute flex w-full -translate-y-1/2 items-center gap-1.5 rounded-md bg-card text-left text-[13px] hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-primary/10 phone:text-xs"
                  style={{
                    top: node.center,
                    height: org && !compact ? 54 : 44,
                    paddingLeft: index ? 10 : outerPadding,
                    paddingRight: index === axes.length - 1 ? outerPadding : 10,
                  }}
                  onPointerEnter={() => setActive(id)}
                  onPointerLeave={() => setActive(null)}
                  onFocus={() => setActive(id)}
                  onBlur={() => setActive(null)}
                  onClick={() => pick({ [axis]: pins[axis] === key ? undefined : key })}
                >
                  {["left", "right"].map(
                    (edge) =>
                      (edge === "left" ? index > 0 : index < axes.length - 1) && (
                        <span
                          key={edge}
                          className="flow-rail absolute w-[5px] rounded-sm"
                          style={{ [edge]: 0, height: Math.max(3, node.size), background: color }}
                        />
                      ),
                  )}
                  <Glyph axis={axis} value={key} compact={compact} />
                  <span className="min-w-0">
                    <span
                      className="block truncate font-semibold"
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
                    <span className="block truncate text-xs text-muted-foreground">
                      {compact && hits >= 100000 ? formatLogCount(hits) : formatNumber(hits)}{" "}
                      {!compact && axis !== "status" && <small>{share(hits, total)}</small>}
                    </span>
                  </span>
                </button>
              )
            })}
          </div>
          {index < tracks.length - 1 && (
            <div ref={index === 0 ? measure : undefined} className="relative min-w-0 overflow-clip">
              <svg
                className="traffic-flow-bands absolute inset-0"
                style={{ "--flow-height": height + "px" } as CSSProperties}
                viewBox={`0 0 100 ${height}`}
                preserveAspectRatio="none"
              >
                {width > 0 && <WaveShapes id={prefix + index} />}
                {links[index].map((band) => (
                  <Band
                    key={band.id}
                    band={band}
                    pick={pick}
                    active={active}
                    setActive={setActive}
                    highlight={highlight}
                    shape={prefix + index}
                    width={width}
                  />
                ))}
              </svg>
            </div>
          )}
        </Fragment>
      ))}
    </div>
  )
}

function Band({
  band,
  pick,
  active,
  setActive,
  highlight,
  shape,
  width,
}: {
  band: ReturnType<typeof bands>[number]
  pick: (patch: Pins) => void
  active: string | null
  setActive: (id: string | null) => void
  highlight: boolean
  shape: string
  width: number
}) {
  const gradient = useId()
  const clip = gradient + "-clip"
  const { id, from, to, hits, path } = band
  const description = from.name + " to " + to.name + ", " + formatNumber(hits) + " requests"
  const select = () => pick({ [from.axis]: from.key, [to.axis]: to.key })
  const highlighted = active === id || active === from.id || active === to.id
  // Group opacity forces a separate blending layer per animated band.
  const opacity = !highlight ? 0.68 : highlighted ? 1 : 0.14
  return (
    <g>
      <defs>
        <linearGradient id={gradient}>
          <stop stopColor={from.color} />
          <stop offset="1" stopColor={to.color} />
        </linearGradient>
        {/* A band can grow past the wave cutoff mid-transition. Its clip must move from the same starting path. */}
        <clipPath id={clip}>
          <path d={path} className="flow-contour" />
        </clipPath>
      </defs>
      <path
        d={path}
        fill={`url(#${gradient})`}
        stroke={`url(#${gradient})`}
        vectorEffect="non-scaling-stroke"
        role="button"
        tabIndex={0}
        aria-label={description}
        opacity={opacity}
        className="flow-contour cursor-pointer focus-visible:stroke-foreground"
        onClick={select}
        onPointerEnter={() => setActive(id)}
        onPointerLeave={() => setActive(null)}
        onFocus={() => setActive(id)}
        onBlur={() => setActive(null)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault()
            select()
          }
        }}
      >
        <title>{description}</title>
      </path>
      {width > 0 && (
        <Wave
          shape={shape}
          clip={clip}
          route={id}
          width={width}
          start={band.start}
          end={band.end}
          thickness={band.thickness}
          opacity={opacity}
          highlighted={highlighted}
        />
      )}
    </g>
  )
}
