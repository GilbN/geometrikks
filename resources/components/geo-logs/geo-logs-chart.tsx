/**
 * Time-series chart for the geo-logs page: bucketed geo-event totals and
 * unique IPs, honoring the shared filter set and the global time range.
 */
import { geoMarks } from "@/lib/color-vision"
import { ChartLegendRow } from "@/components/analytics/chart-legend-row"
import { useMemo, useRef, useState } from "react"
import { Area, CartesianGrid, ComposedChart, Line, XAxis, YAxis } from "recharts"
import { SignalPanel } from "@/components/data/signal-panel"
import { dataState } from "@/components/data/types"
import { ChartOptionsMenu, ScaleNotes } from "@/components/analytics/chart-options-menu"
import { AREA_BARS_OPTIONS, barSpacer, formatLogCount } from "@/components/analytics/chart-utils"
import { StackedBarsLayer, type StackedBarSeries } from "@/components/analytics/stacked-bars"
import { stepChartBucket, useHourlyTicks } from "@/components/analytics/time-chart"
import {
  ChartContainer,
  ChartTooltip,
  useChartResizeAnimation,
  type ChartConfig,
} from "@/components/ui/chart"
import { formatNumber } from "@/lib/api"
import { useChartOptions } from "@/lib/chart-options"
import { scaleSeries } from "@/lib/chart-scale"
import { formatTs } from "@/lib/datetime"
import { useGeoLogTimeSeries } from "@/lib/queries"
import { useTimeRange } from "@/lib/time-range-context"
import { TimeSeriesTooltip } from "@/components/analytics/time-series-tooltip"

const chartConfig = {
  totalEvents: { label: "Events", color: "var(--trend-teal)" },
  uniqueIps: { label: "Unique IPs", color: "var(--trend-violet)" },
} satisfies ChartConfig

const SERIES = ["totalEvents", "uniqueIps"] as const

/** Unique IPs draw at half width centered on Events; unique IPs never exceed events. */
const BAR_SERIES: readonly StackedBarSeries[] = [
  { dataKey: "totalEvents", fill: "var(--color-totalEvents)" },
  { dataKey: "uniqueIps", fill: "var(--color-uniqueIps)", pattern: "rising", widthRatio: 0.5 },
]

function GeoLogsChartBody({
  select,
  inspecting,
  rows,
  granularity,
  bars,
  scale,
  axis,
  isAnimationActive,
  onResize,
  barSpacerStyle,
  animationKey,
}: {
  select: (time: string | null, inspect: boolean) => void
  inspecting: boolean
  rows: readonly { timestamp: string; totalEvents: number; uniqueIps: number }[]
  granularity: string
  bars: boolean
  scale: string
  axis: ReturnType<typeof scaleSeries>["axis"]
  isAnimationActive: boolean | "auto"
  onResize: () => void
  barSpacerStyle: ReturnType<typeof barSpacer>
  animationKey: string
}) {
  const chartRef = useRef<HTMLDivElement>(null)
  const timestamps = useMemo(() => rows.map((row) => row.timestamp), [rows])
  // Short Area views use Recharts' point scale, where hourlyTicks' band-center margin can clip an edge label.
  const tickGranularity = bars || rows.length > 50 ? granularity : undefined
  const ticks = useHourlyTicks(chartRef, timestamps, tickGranularity, 48)

  const inspect = (state: unknown, announce: boolean) => {
    const time = (state as { activeLabel?: unknown }).activeLabel
    select(typeof time === "string" ? time : null, announce)
  }
  return (
    <ChartContainer
      ref={chartRef}
      config={chartConfig}
      onResize={onResize}
      className="h-[280px] w-full"
    >
      <ComposedChart
        accessibilityLayer={false}
        onMouseMove={(state) => inspect(state, false)}
        onClick={(state) => inspect(state, true)}
        onMouseLeave={() => {
          if (!inspecting) select(null, false)
        }}
        data={rows as { timestamp: string; totalEvents: number; uniqueIps: number }[]}
      >
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey="timestamp"
          scale={bars ? "band" : undefined}
          tickLine={false}
          axisLine={false}
          ticks={ticks?.ticks}
          interval={ticks ? 0 : "preserveEnd"}
          tickFormatter={(v: string) => (ticks ? ticks.format(v) : formatTs(v, granularity))}
        />
        <YAxis
          tickLine={false}
          axisLine={false}
          width={48}
          tickFormatter={(v: number) => (scale === "log" ? formatLogCount(v) : formatNumber(v))}
          {...axis}
        />
        <ChartTooltip
          active={inspecting ? false : undefined}
          content={<TimeSeriesTooltip granularity={granularity} />}
        />
        {bars ? (
          <>
            {/* Invisible lines register both series for Y-axis scaling and tooltip readouts
                while StackedBarsLayer paints both bar sets in two SVG paths. */}
            {SERIES.map((key) => (
              <Line
                key={key}
                dataKey={key}
                stroke={`var(--color-${key})`}
                strokeOpacity={0}
                dot={false}
                activeDot={false}
                isAnimationActive={false}
              />
            ))}
            <StackedBarsLayer
              rows={rows}
              series={BAR_SERIES}
              mode="overlay"
              spacer={barSpacerStyle}
              animationKey={animationKey}
            />
          </>
        ) : (
          SERIES.map((key) => (
            <Area
              isAnimationActive={isAnimationActive}
              key={key}
              dataKey={key}
              type="monotone"
              fill={`var(--color-${key})`}
              fillOpacity={0.2}
              strokeDasharray={geoMarks[key].dash?.join(" ")}
              stroke={`var(--color-${key})`}
              strokeWidth={2}
            />
          ))
        )}
      </ComposedChart>
    </ChartContainer>
  )
}

export function GeoLogsChart() {
  const { data, error, isLoading, isError, refetch } = useGeoLogTimeSeries()
  const { range, customRange } = useTimeRange()
  const options = useChartOptions("geo-events", AREA_BARS_OPTIONS)
  const points = useMemo(() => data?.data ?? [], [data])
  const series = useMemo(
    () => scaleSeries(points, SERIES, options.scale, { integer: true }),
    [points, options.scale],
  )
  const state = dataState(isLoading, isError, points.length)
  const bars = options.view.id === "bars"
  const [selected, setSelected] = useState<string | null>(null)
  const [inspecting, setInspecting] = useState(false)
  const select = (time: string | null, inspect: boolean) => {
    setSelected(time)
    setInspecting(inspect)
  }
  const index = points.findIndex((row) => row.timestamp === selected)
  const current = points[index]
  const { isAnimationActive, onResize } = useChartResizeAnimation(series.rows, options.view.id)
  const barSpacerStyle = useMemo(() => barSpacer(points.length), [points.length])
  const rangeKey =
    range === "custom" ? `${customRange?.from ?? ""}:${customRange?.to ?? ""}` : range
  const animationKey = `geo-bars:${options.scale}:${data?.granularity ?? ""}:${rangeKey}`

  return (
    <SignalPanel
      title="Geo events over time"
      description="Event volume and unique clients across the selected range."
      state={state}
      refreshFailed={isError}
      error={error?.message ?? "Failed to load geo event history."}
      onRetry={() => void refetch()}
      bodyClassName="min-h-[280px]"
      actions={
        <>
          <ScaleNotes
            clip={series.clipMax != null ? formatNumber(series.clipMax) : null}
            zerosRaised={series.zerosRaised}
          />
          <ChartOptionsMenu
            title="Geo events over time"
            spec={AREA_BARS_OPTIONS}
            options={options}
          />
        </>
      }
      legend={
        <ChartLegendRow
          label="Geo event chart legend"
          announce={inspecting}
          line={!bars}
          stamp={current && formatTs(current.timestamp, data?.granularity)}
          entries={SERIES.map((key) => ({
            key,
            ...chartConfig[key],
            mark: geoMarks[key],
            value: current && formatNumber(current[key]),
          }))}
        />
      }
    >
      {data && (
        <div
          role="application"
          aria-label="Geo events. Arrow keys read one bucket at a time."
          tabIndex={0}
          className="focus-visible:outline-ring"
          onKeyDown={(event) => stepChartBucket(event, points, index, (time) => select(time, true))}
        >
          <GeoLogsChartBody
            select={select}
            inspecting={inspecting}
            rows={series.rows}
            granularity={data.granularity}
            bars={bars}
            scale={options.scale}
            axis={series.axis}
            isAnimationActive={isAnimationActive}
            onResize={onResize}
            barSpacerStyle={barSpacerStyle}
            animationKey={animationKey}
          />
        </div>
      )}
    </SignalPanel>
  )
}
