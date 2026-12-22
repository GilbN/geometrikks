import { useTheme } from "@/components/theme-provider"
import { Bar, BarChart, Cell, ReferenceLine, XAxis } from "recharts"
import type { IpProfileResponse } from "@/generated/api/types.gen"
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart"
import { stepChartBucket } from "@/components/analytics/time-chart"
import { TimeSeriesTooltip } from "@/components/analytics/time-series-tooltip"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { formatBytes, formatNumber } from "@/lib/api"
import { formatTs } from "@/lib/datetime"
import { formatDurationOrNa } from "@/lib/timing"
import { useId, useRef, useState } from "react"
import { Pattern, StatusSplit } from "@/components/status-marks"
import { HTTP_CLASSES } from "@/lib/color-vision"
import { bucketFloor } from "./signals"

const SPARK_CONFIG = { hits: { label: "Requests", color: "var(--chart-1)" } } satisfies ChartConfig

function Tile({ value, label, hint }: { value: string; label: string; hint?: string }) {
  const tile = (
    <div className="min-w-0">
      <div className="truncate text-base font-semibold tabular-nums">{value}</div>
      <div className="text-[11px] text-muted-foreground">{label}</div>
    </div>
  )
  if (!hint) return tile
  return (
    <Tooltip>
      <TooltipTrigger asChild>{tile}</TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  )
}

export function IpStatsBlock({
  profile,
  banCreatedAt,
  onZoom,
}: {
  profile: IpProfileResponse
  banCreatedAt: string | null
  /** A bar was clicked; the caller narrows the time range to that bucket. */
  onZoom: (from: string, to: string) => void
}) {
  const patternId = useId()
  const { patternStyle } = useTheme()
  const start = useRef<React.Touch | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const total = profile.totalRequests
  if (total === 0) {
    return <p className="text-sm text-muted-foreground">No requests in this range.</p>
  }
  const peak = profile.peak
  // API timestamps carry a +00:00 offset; bucketFloor returns "...Z". Same
  // string form on both sides or the ReferenceLine never matches a bar.
  const series = profile.series.map((b) => ({
    ...b,
    timestamp: new Date(b.timestamp).toISOString(),
  }))
  const boundary = banCreatedAt ? bucketFloor(banCreatedAt, profile.granularity) : null
  const afterAlert = (timestamp: string) =>
    banCreatedAt != null && Date.parse(timestamp) >= Date.parse(banCreatedAt)
  const counts = HTTP_CLASSES.map((status) => ({
    status,
    count: profile[`status${status}` as const],
  }))
  const other = Math.max(0, total - counts.reduce((sum, entry) => sum + entry.count, 0))
  const mix = [...counts, ...(other ? [{ status: "other" as const, count: other }] : [])].map(
    (entry) => ({ ...entry, share: entry.count / total }),
  )
  const index = series.findIndex((row) => row.timestamp === selected)
  const bucket = series[index]
  // Chart-level click so the whole column is a target, not only the bar's
  // painted height; activeLabel is the hovered column's x value.
  const zoomToBucket = (state: unknown) => {
    const from = (state as { activeLabel?: string } | undefined)?.activeLabel
    if (!from) return
    const to = new Date(from)
    // Daily buckets are local days, so the next boundary is the next local midnight (23 or 25 hours across DST).
    if (profile.granularity === "daily") to.setDate(to.getDate() + 1)
    else to.setUTCHours(to.getUTCHours() + 1)
    onZoom(from, to.toISOString())
  }
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-4 gap-3">
        <Tile value={formatNumber(total)} label="requests" />
        <Tile value={formatBytes(profile.totalBytes)} label="sent" />
        <Tile
          value={formatDurationOrNa(profile.avgRequestTime)}
          label="avg time"
          hint={`p95 ${formatDurationOrNa(profile.p95RequestTime)} from ${formatNumber(profile.timedRequests)} timed requests`}
        />
        <Tile
          value={peak ? formatTs(peak.timestamp, profile.granularity) : "n/a"}
          label={peak ? `peak, ${formatNumber(peak.hits)}` : "peak"}
        />
      </div>

      <StatusSplit patternStyle={patternStyle} mix={mix} />
      <div
        role="application"
        aria-label="Requests by time. Use arrow keys to read a bucket."
        tabIndex={0}
        className="touch-pan-y touch-pinch-zoom focus-visible:outline-ring"
        onKeyDown={(event) => stepChartBucket(event, series, index, setSelected)}
        onMouseMove={() => setSelected(null)}
        onTouchStart={(event) => {
          start.current = event.touches.length === 1 ? event.touches[0] : null
        }}
        onTouchMove={(event) => {
          if (event.touches.length !== 1 || !start.current) return
          const finger = event.touches[0]
          const dx = Math.abs(finger.clientX - start.current.clientX)
          const dy = Math.abs(finger.clientY - start.current.clientY)
          if (Math.max(dx, dy) < 6) return
          if (dy >= dx) {
            start.current = null
            return
          }
          const box = event.currentTarget.getBoundingClientRect()
          const offset = (event.touches[0].clientX - box.left) / box.width
          setSelected(series[Math.floor(offset * series.length)]?.timestamp ?? null)
        }}
      >
        {banCreatedAt && boundary && series.some((row) => row.timestamp === boundary) && (
          <div className="text-xs">Ban alert · {formatTs(banCreatedAt, "hourly")}</div>
        )}
        <ChartContainer config={SPARK_CONFIG} className="h-16 w-full">
          {/* Recharts writes cursor:default inline on its wrapper, so a class on the container loses. */}
          <BarChart
            accessibilityLayer={false}
            data={series}
            margin={{ top: 2, right: 0, bottom: 0, left: 0 }}
            barCategoryGap={1}
            onClick={zoomToBucket}
            style={{ cursor: "pointer" }}
          >
            <defs>
              <Pattern id={patternId} pattern="rising" color="var(--data-error)" />
            </defs>
            <XAxis dataKey="timestamp" hide />
            <ChartTooltip
              cursor={{ stroke: "none" }}
              active={bucket ? false : undefined}
              content={
                <TimeSeriesTooltip
                  granularity={profile.granularity}
                  formatter={(value, _name, item) => {
                    const bucket = item.payload as
                      | { errorHits?: number; timestamp?: string }
                      | undefined
                    const errors = Number(bucket?.errorHits ?? 0)
                    const afterBan = afterAlert(bucket?.timestamp ?? "")
                    return (
                      <span className="flex w-full flex-col gap-0.5">
                        {afterBan && (
                          <span className="font-medium text-foreground">After ban alert</span>
                        )}
                        <span className="flex justify-between gap-3">
                          <span className="text-muted-foreground">Requests</span>
                          <span className="font-mono tabular-nums">
                            {formatNumber(Number(value))}
                          </span>
                        </span>
                        <span className="flex justify-between gap-3">
                          <span className="text-muted-foreground">400 and above</span>
                          <span className="font-mono tabular-nums">{formatNumber(errors)}</span>
                        </span>
                        <span className="text-[10px] text-muted-foreground">
                          Click to zoom the time range to this bucket
                        </span>
                      </span>
                    )
                  }}
                />
              }
            />
            <Bar dataKey="hits" fill="var(--color-hits)" radius={1} isAnimationActive={false}>
              {series.map((b) => (
                <Cell
                  key={b.timestamp}
                  fill={afterAlert(b.timestamp) ? `url(#${patternId})` : "var(--color-hits)"}
                />
              ))}
            </Bar>
            {boundary && <ReferenceLine x={boundary} stroke="var(--background)" strokeWidth={5} />}
            {boundary && (
              <ReferenceLine
                x={boundary}
                stroke="var(--data-error)"
                strokeDasharray="4 2"
                strokeWidth={2}
              />
            )}
          </BarChart>
        </ChartContainer>
        <div aria-live="polite" className="text-xs">
          {bucket && (
            <>
              {formatTs(bucket.timestamp, profile.granularity)} · {formatNumber(bucket.hits)}{" "}
              requests · {formatNumber(bucket.errorHits)} with status 400 and above{" "}
              {afterAlert(bucket.timestamp) && "· After ban alert"}
            </>
          )}
        </div>
      </div>

      <div className="flex justify-between text-[11px] text-muted-foreground tabular-nums">
        <span>first {profile.firstSeen ? formatTs(profile.firstSeen, "hourly") : "n/a"}</span>
        <span>last {profile.lastSeen ? formatTs(profile.lastSeen, "hourly") : "n/a"}</span>
      </div>
    </div>
  )
}
