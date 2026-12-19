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
import { columnGroups, share, sum, type Key, type Pins } from "./model"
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
  large = false,
}: {
  axis: Dimension
  value: Key
  compact?: boolean
  large?: boolean
}) {
  const Icon = icons[axis]
  if (axis === "status" || (compact && axis === "asn")) return null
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
    color:
      axis === "status"
        ? statusColor(cells[0].status)
        : key === null
          ? themed
            ? "var(--muted-foreground)"
            : "#839cb8"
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
      // The wrapper clips the vertical strokes so only the lines between ribbons show.
      const curve = (inset: number) =>
        `M-1 ${start + inset} C47 ${start + inset} 53 ${end + inset} 101 ${end + inset}`
      const path = `${curve(0)} v${width} C53 ${end + width} 47 ${start + width} -1 ${start + width} Z`
      const inset = Math.min(0.08 * width, 0.02 * width + 0.4)
      const edges = curve(inset) + curve(width - inset)
      const band = {
        id: from.id + to.id,
        from,
        to,
        hits,
        path,
        edges,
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

export function Diagram({
  waves,
  axes,
  side,
  cells,
  rows,
  total,
  pick,
  pins,
}: {
  waves: boolean
  axes: Dimension[]
  side: number
  cells: TrafficFlowCell[]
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
      ".flow-node, .flow-contour, .flow-projection",
    )) {
      const path = element.getAttribute("d")
      const { style } = element
      style.setProperty("--flow-from", path ? `path("${path}")` : style.top || style.transform)
    }
  }, [rows, width])
  const [active, setActive] = useState<string | null>(null)
  const compact = axes.length === 2
  const outerPadding = compact ? 5 : 4
  const { colorVision, resolvedTheme, paletteTheme } = useTheme()
  const themed = colorVision !== "standard" || resolvedTheme === "light" || !!paletteTheme
  const selected = new Set(rows)
  const detail = Object.values(pins).some((key) => key !== undefined)
  const columns = axes.map((axis) => column(axis, cells, selected, pins, themed))
  const count = Math.max(...columns.map((nodes) => nodes.length))
  const min = compact ? 48 : axes.includes("asn") ? 56 : 49
  const height = count >= 5 ? (compact ? 344 : 391) : count >= 3 ? 288 : 198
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
  const highlight =
    tracks.some((track) => track.some((node) => node.hits && node.id === active)) ||
    links.some((pair) => pair.some((band) => band.hits && band.id === active))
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
          : "min(21%,171px) 1fr min(25%,204px) 1fr min(21%,171px)",
      }}
    >
      {tracks.map((track, index) => (
        <Fragment key={axes[index]}>
          <div className="relative min-w-0">
            {track.map((node) => {
              const { axis, key, name, hits, count, color, id } = node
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
                  className="flow-node absolute flex w-full -translate-y-1/2 items-center rounded-md text-left focus-visible:ring-2 focus-visible:ring-ring"
                  style={
                    {
                      "--flow-tone": color,
                      top: node.center,
                      height: org && !compact ? 54 : 44,
                      paddingLeft: index ? (compact ? 10 : 15) : outerPadding,
                      paddingRight: index === axes.length - 1 ? outerPadding : compact ? 10 : 14,
                      gap: compact ? 6 : 8,
                      fontSize: compact ? 12 : 14,
                    } as CSSProperties
                  }
                  onPointerEnter={(event) => {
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
                  <Glyph axis={axis} value={key} compact={compact} large={!compact} />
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
                    incoming={side + index === 0}
                    detail={detail}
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
  incoming,
  detail,
  pick,
  active,
  setActive,
  highlight,
  shape,
  width,
}: {
  band: ReturnType<typeof bands>[number]
  incoming: boolean
  detail: boolean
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
  const select = () => {
    if (!hits) return
    setActive(null)
    pick({ [from.axis]: from.key, [to.axis]: to.key })
  }
  const highlighted = active === id || active === from.id || active === to.id
  // Group opacity forces a separate blending layer per animated band.
  const base = (detail ? 0.9 : 0.79) - (band.thickness > 42 ? 0.035 : 0)
  const opacity = !hits ? 0 : !highlight ? base : highlighted ? 1 : 0.12
  return (
    <g>
      <defs>
        <linearGradient id={gradient}>
          <stop stopColor={from.color} stopOpacity=".96" />
          <stop offset=".46" stopColor={from.color} stopOpacity=".8" />
          <stop offset=".96" stopColor={to.color} stopOpacity=".96" />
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
        stroke={
          band.thickness < 1 ? `url(#${gradient})` : band.thickness < 4 ? "none" : "var(--card)"
        }
        vectorEffect="non-scaling-stroke"
        role={hits ? "button" : undefined}
        tabIndex={hits ? 0 : undefined}
        aria-hidden={!hits}
        pointerEvents={hits ? undefined : "none"}
        aria-label={hits ? description : undefined}
        opacity={opacity}
        className="flow-contour flow-band cursor-pointer focus-visible:stroke-foreground"
        onClick={select}
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") setActive(id)
        }}
        onPointerLeave={() => setActive(null)}
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible")) setActive(id)
        }}
        onBlur={() => setActive(null)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault()
            select()
          }
        }}
      >
        {hits > 0 && <title>{description}</title>}
      </path>
      <path
        d={band.edges}
        aria-hidden="true"
        pointerEvents="none"
        fill="none"
        stroke="white"
        vectorEffect="non-scaling-stroke"
        className="flow-contour flow-edge"
        opacity={band.thickness > 6 ? opacity * 0.12 : 0}
      />
      {width > 0 && (
        <Wave
          shape={shape}
          clip={clip}
          middle={incoming ? to.id : from.id}
          outer={incoming ? from.id : to.id}
          incoming={incoming}
          width={width}
          start={band.start}
          end={band.end}
          thickness={band.thickness}
          opacity={opacity}
          highlighted={Boolean(hits) && highlighted}
        />
      )}
    </g>
  )
}
