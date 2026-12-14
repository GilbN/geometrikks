import { useTrafficPoint } from "@/hooks/use-request-preview"
import { useId, useMemo, useRef, useState, type PointerEvent } from "react"
import { Area, AreaChart, CartesianGrid, ReferenceLine, XAxis, YAxis } from "recharts"
import { Link } from "@tanstack/react-router"
import { ArrowUpRight } from "lucide-react"
import { Switch } from "@/components/ui/switch"
import { Button } from "@/components/ui/button"
import { ChartContainer } from "@/components/ui/chart"
import { Pattern, MarkKey } from "@/components/status-marks"
import { useTheme } from "@/components/theme-provider"
import { errorTimelines, levelColor } from "@/components/error-logs/timeline-config"
import { formatNumber, type ProblemSummary } from "@/lib/api"
import { useTimeRange } from "@/lib/time-range-context"
import { rangeSubtitle } from "@/lib/time-range-labels"
import { cn } from "@/lib/utils"
import {
  bucketLabel as label,
  metrics,
  type Metric,
  type Interval,
  type plotSeries,
  type errorPoints,
} from "./traffic-series"
import { Jump } from "./panels"
import type { ErrorTimelineBucket } from "@/generated/api/types.gen"

export type RequestOverlay = {
  visible: boolean
  setVisible: (visible: boolean) => void
  points: ReturnType<typeof errorPoints>
  sparse?: boolean
  keptSince?: number
}

type ChartMetric = Metric | "logs"
type Point = ReturnType<typeof plotSeries>[number] & { levels?: ErrorTimelineBucket }
const valueColors: Record<Metric, string> = {
  totalRequests:
    "text-[color:color-mix(in_oklab,var(--primary)_80%,var(--foreground))] dark:text-primary",
  status5xx: "text-(color:--status-5xx-text)",
  avgRequestTime:
    "text-[color:color-mix(in_oklab,var(--chart-1)_80%,var(--foreground))] dark:text-chart-1",
}
const SLOP_PX = 8
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 })
const time = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
})
const date = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" })
export const trafficNumber = (value: number | null, metric: ChartMetric) =>
  value == null
    ? "n/a"
    : metric === "avgRequestTime"
      ? formatNumber(Math.round(value * 1000)) + " ms"
      : formatNumber(value)

function bucketValue(value: number | null, metric: ChartMetric) {
  const formatted = trafficNumber(value, metric)
  if (value == null || metric === "avgRequestTime") return formatted
  const unit =
    metric === "logs" ? "error line" : metric === "status5xx" ? "server error" : "request"
  return formatted + " " + unit + (value === 1 ? "" : "s") + (value === 0 ? " recorded" : "")
}

export function ErrorLogsLink() {
  return (
    <Link
      className="tap-area inline-flex items-center gap-1 text-[13px] font-medium text-primary hover:underline"
      to="/error-logs"
      search={{ tab: "lines" }}
    >
      Error Logs <ArrowUpRight aria-hidden className="size-3.5" />
    </Link>
  )
}

export function TrafficPlot({
  start,
  end,
  points,
  prior,
  previousStart,
  comparisonError,
  overlay,
  metric,
  granularity,
  readsRaw = false,
  preview,
  problem,
}: Interval & {
  points: Point[]
  prior: Point[]
  previousStart?: number
  comparisonError: React.ReactNode
  overlay?: RequestOverlay
  metric: ChartMetric
  granularity?: "hourly" | "daily"
  readsRaw?: boolean
  preview?: (point: Point) => void
  problem?: ProblemSummary
}) {
  const id = useId().replaceAll(":", "")
  const { range } = useTimeRange()
  const logs = metric === "logs"
  const config = errorTimelines[useTheme().patternStyle]
  const levels = logs
    ? config.keys
        .map((key) => ({
          key,
          color: levelColor(key),
          mark: config.marks[key],
          total: points.reduce((sum, p) => sum + (p.levels?.[key] ?? 0), 0),
        }))
        .filter((level) => level.total > 0)
    : []
  const errors = overlay?.points
  const selectableErrors = useMemo(() => {
    if (!errors?.length) return []
    // Error Logs includes the range end. Requests has no matching bucket at that instant.
    const selectable = new Set(points.map((point) => point.timestamp))
    return errors.filter((point) => selectable.has(point.timestamp))
  }, [errors, points])
  const slider = useRef<HTMLInputElement>(null)
  // A range input can match :focus-visible even after a click or tap.
  const [pointerFocus, setPointerFocus] = useState(false)
  // Focus and native range changes can update the selection before pointerup.
  const repeatPress = useRef<{ bucket: number; x: number } | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const { point, select } = useTrafficPoint()
  const linked = point?.metric === metric && point.granularity === granularity ? point.bucket : null
  // While dragging, the slider follows the pointer. Only the release goes in the URL.
  const [selected, setSelected] = useState(linked)
  const [previous, setPrevious] = useState(linked)
  if (previous !== linked) {
    setPrevious(linked)
    setSelected(linked)
    setHover(null)
  }
  function commit(bucket: number | null) {
    setSelected(bucket)
    if (!granularity || bucket === linked) return
    if (bucket == null) select()
    else if (metric === "logs") select({ bucket, granularity, metric, chart: "logs" })
    else select({ bucket, granularity, metric, chart: "requests" })
  }
  const active = points.find((p) => p.timestamp === (hover ?? selected))
  if (selected !== null && hover === null && !active) setSelected(null)
  const comparison =
    active && previousStart != null
      ? prior.find((p) => {
          const at = previousStart + (active.start + active.end) / 2 - start
          return at >= p.start && at < p.end
        })
      : undefined
  // A native slider spaces its steps evenly. Partial days, expired hours and DST do not.
  function bucketAt(event: PointerEvent<HTMLInputElement>) {
    const bounds = event.currentTarget.getBoundingClientRect()
    const fraction = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width))
    const at = Math.min(logs ? end : end - 1, start + fraction * (end - start))
    return points.find((point) => point.start <= at && at < point.end)?.timestamp ?? null
  }
  const incident = problem ? Date.parse(problem.returnedAt ?? problem.firstSeen) : NaN
  const open = () => {
    if (active) preview?.(active)
  }
  function clearSelection(fromPointer = false) {
    // Focusing the slider selects a bucket, so return focus before clearing it.
    slider.current?.focus({ preventScroll: true })
    setPointerFocus(fromPointer)
    setHover(null)
    commit(null)
  }
  const color = logs ? "var(--data-error)" : metrics[metric].color
  if (!points.some((p) => p.value != null))
    return (
      <div className="my-auto py-8 text-sm text-muted-foreground">
        {metric === "avgRequestTime"
          ? "No measured request times."
          : "No traffic data for this range."}
        {comparisonError}
      </div>
    )
  const compared = prior.some((p) => p.value != null)
  const width = metric === "avgRequestTime" ? 54 : 42
  const axis = end - start <= 86400000 ? time : date
  const right = axis === date ? 28 : 21
  const marker =
    incident >= start && incident < end ? (incident - start) / (end - start) : undefined
  const counts = active?.levels
  const breakdown = counts
    ? levels.map(({ key, color }) => ({
        key,
        color: key === "debug" ? "var(--muted-foreground)" : color,
        text: key + " " + formatNumber(counts[key]),
      }))
    : []
  const bucketTime = active && label(logs ? active.start : active.timestamp)
  const value = active && bucketValue(active.value, metric)
  const readout = active ? bucketTime + " · " + value : "Select a bucket with the arrow keys"
  const error = active && selectableErrors.find((point) => point.timestamp === active.timestamp)
  const errorValue = error && bucketValue(error.value, "logs")
  const errorNote =
    error &&
    (error.start !== error.covered.start ||
    error.end !== error.covered.end ||
    error.covered.start !== active.covered.start ||
    error.covered.end !== active.covered.end
      ? " · " + label(error.start) + " to " + label(error.end - 1)
      : "") + (error.start < (overlay?.keptSince ?? 0) ? " · Older lines may have expired" : "")
  const description = (
    <>
      <b>
        {bucketTime} ·{" "}
        <span className={cn("inline-block", !logs && active?.value != null && valueColors[metric])}>
          {value}
        </span>
      </b>
      {!logs && !readsRaw && <span className="whitespace-nowrap"> · Whole bucket</span>}
      {breakdown.length > 0 && (
        <div className="font-medium tabular-nums [--data-error:var(--status-5xx-text)] [--data-warning:var(--status-4xx-text)]">
          {breakdown.map(({ key, color, text }, index) => (
            <span key={key} className="inline-block">
              {index > 0 && <span className="mx-1 text-muted-foreground">·</span>}
              <span style={{ color }}>{text}</span>
            </span>
          ))}
        </div>
      )}
      {errorValue && (
        <div className="flex items-center gap-1.5">
          <i aria-hidden className="w-3 shrink-0 border-t-2 border-dotted border-(--data-error)" />
          <span>
            <span className="font-medium text-(color:--status-5xx-text)">{errorValue}</span>
            {errorNote}
          </span>
        </div>
      )}
      {compared && comparison && (
        <div className="text-muted-foreground">
          Previous · {label(logs ? comparison.start : comparison.timestamp)} ·{" "}
          <span className="inline-block">{bucketValue(comparison.value, metric)}</span>
        </div>
      )}
    </>
  )
  return (
    <>
      {!logs && !readsRaw && (
        <div className="sr-only">
          Request values include whole buckets. Request previews stay within the selected range.
        </div>
      )}
      <div className="relative mt-auto pt-5">
        {marker != null && (
          <span
            className="pointer-events-none absolute top-0 z-10 whitespace-nowrap rounded-md bg-card px-1.5 text-[11px] font-medium text-[var(--pulse-danger)]"
            style={{ left: "clamp(0px," + marker * 100 + "% - 55px,100% - 182px)" }}
          >
            {axis === date && date.format(incident) + " "}
            {time.format(incident)} · {problem?.returnedAt ? "Returned" : "New problem"}
          </span>
        )}
        <ChartContainer
          config={{}}
          className="traffic-chart aspect-auto h-56 w-full phone:h-44"
          style={{ "--traffic-clip": "url(#" + id + "-sweep)" } as React.CSSProperties}
          aria-hidden
        >
          <AreaChart
            data={logs ? points : undefined}
            accessibilityLayer={false}
            margin={{ left: 0, right, bottom: 0, top: 4 }}
          >
            <defs>
              {/* One clip keeps late error data in step with Requests when the pointer moves. */}
              <clipPath id={id + "-sweep"}>
                <rect className="traffic-sweep" width="100%" height="100%" />
              </clipPath>
              {levels.map(({ key, color, mark }) =>
                mark.pattern !== "solid" ? (
                  <Pattern key={key} id={id + key} pattern={mark.pattern} color={color} />
                ) : (
                  <linearGradient key={key} id={id + key} x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0%" stopColor={color} stopOpacity=".45" />
                    <stop offset="100%" stopColor={color} stopOpacity=".08" />
                  </linearGradient>
                ),
              )}
              {overlay && (
                <linearGradient id={id + "-errors"} x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stopColor="var(--data-error)" stopOpacity=".44" />
                  <stop offset="100%" stopColor="var(--data-error)" stopOpacity=".07" />
                </linearGradient>
              )}
              <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor={color} stopOpacity=".32" />
                <stop offset="100%" stopColor={color} stopOpacity=".02" />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} strokeDasharray="3 4" />
            <XAxis
              dataKey="position"
              type="number"
              domain={[0, 1]}
              allowDataOverflow
              ticks={[0, 0.25, 0.5, 0.75, 1]}
              axisLine={false}
              tickLine={false}
              tickMargin={9}
              tickFormatter={(x) => axis.format(start + x * (end - start))}
            />
            <YAxis
              width={width}
              tickLine={false}
              axisLine={false}
              tickFormatter={(n) =>
                metric === "avgRequestTime" ? compact.format(n * 1000) + "ms" : compact.format(n)
              }
            />
            {logs ? (
              levels.map(({ key, color, mark }) => (
                <Area
                  key={key}
                  type="monotone"
                  dataKey={"levels." + key}
                  stackId="levels"
                  stroke={color}
                  strokeWidth={1.8}
                  fill={"url(#" + id + key + ")"}
                  fillOpacity={mark.pattern === "solid" ? 1 : 0.55}
                  isAnimationActive={false}
                  dot={points.length === 1}
                />
              ))
            ) : (
              <Area
                data={points}
                type="monotone"
                dataKey="value"
                stroke={color}
                fill={"url(#" + id + ")"}
                fillOpacity={1}
                strokeWidth={2}
                dot={
                  metric === "avgRequestTime"
                    ? ({ cx, cy, index }) =>
                        points[index]?.value != null &&
                        points[index - 1]?.value == null &&
                        points[index + 1]?.value == null ? (
                          <circle key={index} cx={cx} cy={cy} r={3} fill={color} />
                        ) : (
                          <></>
                        )
                    : points.length === 1
                }
                isAnimationActive={false}
              />
            )}
            {selectableErrors.length > 0 && (
              <Area
                data={selectableErrors}
                type="monotone"
                dataKey="value"
                stroke="var(--data-error)"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeDasharray="0.5 4"
                fill={"url(#" + id + "-errors)"}
                fillOpacity={1}
                isAnimationActive={false}
                dot={selectableErrors.length === 1}
              />
            )}
            {compared && (
              <Area
                data={prior}
                type="monotone"
                dataKey="value"
                stroke="var(--muted-foreground)"
                strokeDasharray="4 4"
                fill="none"
                isAnimationActive={false}
                dot={false}
              />
            )}
            {marker != null && (
              <ReferenceLine x={marker} stroke="var(--pulse-danger)" strokeDasharray="4 3" />
            )}
            {active && <ReferenceLine x={active.position} stroke={color} />}
          </AreaChart>
        </ChartContainer>
        <input
          ref={slider}
          type="range"
          data-pointer-focus={pointerFocus || undefined}
          aria-label={(logs ? "Error log lines" : metrics[metric].label) + " by bucket"}
          min={0}
          max={points.length - 1}
          value={active ? points.indexOf(active) : 0}
          aria-valuetext={
            (breakdown.length ? breakdown.map(({ text }) => text).join(" · ") + ", " : "") +
            (compared && comparison
              ? readout +
                ", previous " +
                label(logs ? comparison.start : comparison.timestamp) +
                ", " +
                bucketValue(comparison.value, metric)
              : readout) +
            (errorValue ? ", " + errorValue + errorNote : "")
          }
          className="absolute inset-y-5 cursor-crosshair touch-pan-y appearance-none bg-transparent opacity-0"
          style={{ left: width, width: "calc(100% - " + (width + right) + "px)" }}
          onFocus={() => {
            setHover(null)
            const bucket = active?.timestamp ?? points[0].timestamp
            if (slider.current?.matches(":focus-visible") && !slider.current.matches(":active"))
              commit(bucket)
            else setSelected(bucket)
          }}
          onBlur={() => setPointerFocus(false)}
          onChange={(event) => commit(points[event.currentTarget.valueAsNumber].timestamp)}
          onPointerDown={(event) => {
            if (!event.isPrimary || event.button !== 0) return
            event.preventDefault()
            const bucket = bucketAt(event)
            repeatPress.current =
              bucket !== null && bucket === selected ? { bucket, x: event.clientX } : null
            event.currentTarget.setPointerCapture(event.pointerId)
            setHover(null)
            if (event.pointerType === "mouse") {
              setPointerFocus(true)
              event.currentTarget.focus({ preventScroll: true })
              setSelected(bucket)
            }
          }}
          onPointerUp={(event) => {
            if (!event.isPrimary || !event.currentTarget.hasPointerCapture(event.pointerId)) return
            const bucket = bucketAt(event)
            setPointerFocus(true)
            event.currentTarget.focus({ preventScroll: true })
            commit(repeatPress.current?.bucket === bucket ? null : bucket)
            repeatPress.current = null
          }}
          onPointerLeave={() => setHover(null)}
          onPointerMove={(event) => {
            if (!event.isPrimary) return
            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
              const bucket = bucketAt(event)
              const press = repeatPress.current
              if (
                press &&
                (press.bucket !== bucket || Math.abs(event.clientX - press.x) > SLOP_PX)
              ) {
                repeatPress.current = null
              }
              setSelected(bucket)
            } else if (event.pointerType === "mouse" && !event.buttons && selected === null) {
              setHover(bucketAt(event))
            }
          }}
          onKeyDown={(event) => {
            setPointerFocus(false)
            setHover(null)
            if (event.key === "Enter") {
              // The sheet focuses Close immediately. The same Enter can activate it.
              event.preventDefault()
              open()
            }
            if (event.key === "Escape") clearSelection()
          }}
        />
        {active && hover !== null && (
          <div
            className="pointer-events-none absolute top-8 z-20 max-w-[calc(100%-42px)] rounded-md border bg-popover p-2 text-xs text-popover-foreground shadow-sm"
            style={active.position > 0.5 ? { left: 42 } : { right: 8 }}
          >
            {description}
            <div className="mt-1 text-muted-foreground">Click to select a bucket</div>
          </div>
        )}
      </div>
      {active && hover === null && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted p-2 text-xs">
          <div>
            {description}
            {active.clipped && (
              <p>
                Preview only covers {label(active.start)} to {label(active.end)}.
              </p>
            )}
          </div>
          <div className="ml-auto flex items-center gap-1 phone:w-full">
            <Button
              variant="outline"
              size="sm"
              data-show-requests=""
              disabled={!preview}
              className="phone:h-11 phone:flex-1 phone:scroll-mb-16"
              onClick={open}
            >
              {logs ? "Show lines" : "Show requests"}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="phone:h-11"
              onClick={(event) => clearSelection(event.detail > 0)}
            >
              Clear
            </Button>
          </div>
        </div>
      )}
      <div
        className={cn(
          "flex flex-wrap items-center gap-4 text-xs text-muted-foreground",
          overlay && "max-[500px]:gap-y-1 max-[500px]:gap-x-4",
          logs && "gap-y-2 phone:gap-x-1.5 phone:text-[11px] max-[350px]:gap-x-1!",
        )}
      >
        {logs ? (
          levels.map(({ key, color, mark, total }) => (
            <span
              className="flex items-center gap-1 capitalize max-[350px]:gap-0.5 max-[350px]:[&_svg]:size-2.5"
              key={key}
            >
              <MarkKey color={color} mark={mark} />
              {key}
              <b className="font-medium text-foreground phone:hidden">{formatNumber(total)}</b>
            </span>
          ))
        ) : (
          <span className="flex items-center gap-1.5">
            <i className="w-4 border-t-2" style={{ borderColor: color }} />
            {rangeSubtitle(range)}
          </span>
        )}
        {compared && (
          <span className="flex items-center gap-1.5">
            <i className="w-4 border-t-2 border-dashed border-muted-foreground max-[350px]:w-2" />
            {logs ? (
              <span>
                Prev<span className="max-[350px]:sr-only">ious</span>
                <span className="phone:sr-only"> period</span>
              </span>
            ) : (
              "Previous period"
            )}
          </span>
        )}
        {comparisonError}
        <div
          className={cn(
            "contents",
            overlay &&
              "max-[500px]:flex max-[500px]:flex-wrap max-[500px]:w-full max-[500px]:items-center max-[500px]:gap-3",
          )}
        >
          {overlay && (
            <label className="flex cursor-pointer items-center gap-2 max-[500px]:min-h-8">
              <Switch
                size="sm"
                checked={overlay.visible}
                onCheckedChange={overlay.setVisible}
                aria-label="Show error log lines"
                className="data-checked:bg-(--data-error)"
              />
              <span className={cn(overlay.visible && "text-foreground")}>Error log lines</span>
            </label>
          )}
          {overlay?.sparse && (
            <span className="max-[500px]:order-last max-[500px]:basis-full">
              Choose a shorter range to see error log lines.
            </span>
          )}
          <span className="ml-auto">
            {logs ? (
              <ErrorLogsLink />
            ) : (
              <Jump
                to="/analytics"
                point={
                  active && selected !== null && granularity && preview
                    ? { bucket: active.timestamp, granularity, metric, chart: "requests" }
                    : undefined
                }
              >
                Analytics
              </Jump>
            )}
          </span>
        </div>
      </div>
    </>
  )
}
