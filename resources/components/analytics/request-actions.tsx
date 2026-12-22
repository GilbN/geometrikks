import { ChartCursorProvider, type ChartZoom } from "./chart-cursor"
import { useCardChartGranularity } from "@/lib/queries"
import { modalLayerOpen } from "@/lib/shortcuts"
import { createContext, useContext, useEffect, useMemo } from "react"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useRequestPreview, useTrafficPoint } from "@/hooks/use-request-preview"
import type { TrafficPoint } from "@/lib/request-investigation"
import { bucketInterval } from "./traffic-series"
import { useReadsRawRows } from "./use-traffic-buckets"

const Investigation = createContext<
  (ReturnType<typeof useTrafficPoint> & Pick<ReturnType<typeof useRequestPreview>, "open">) | null
>(null)

export function RequestActionsProvider({
  children,
  zoom,
}: {
  children: React.ReactNode
  zoom: ChartZoom
}) {
  const { open } = useRequestPreview()
  const selection = useTrafficPoint()
  const granularity = useCardChartGranularity()
  const pinned = selection.point?.granularity === granularity ? selection.point.bucket : undefined
  // A mouse click leaves focus on the page so Home and End still scroll it.
  useEffect(() => {
    if (pinned == null) return
    const clear = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || modalLayerOpen()) return
      if (
        event.target === document.body ||
        (event.target instanceof Element && event.target.closest("[data-request-actions]"))
      )
        selection.select()
    }
    window.addEventListener("keydown", clear)
    return () => window.removeEventListener("keydown", clear)
  }, [pinned, selection])
  return (
    <Investigation.Provider value={{ ...selection, open }}>
      <ChartCursorProvider zoom={zoom} pinned={pinned}>
        {children}
      </ChartCursorProvider>
    </Investigation.Provider>
  )
}

const dates = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZoneName: "shortOffset",
})
const modes = [
  ["totalRequests", "Requests"],
  ["status5xx", "5xx"],
  ["avgRequestTime", "Slowest"],
] as const

export function useRequestActions(
  id: string,
  rows: readonly { timestamp: string }[],
  granularity: string | undefined,
  range: { startMs: number; endMs: number },
  utcDays: boolean,
  frame: React.RefObject<HTMLDivElement | null>,
) {
  const investigation = useContext(Investigation)
  const raw = useReadsRawRows()
  const enabled = !!investigation
  const times = useMemo(
    () => (enabled ? rows.map((row) => Date.parse(row.timestamp)) : []),
    [enabled, rows],
  )
  if (
    !investigation ||
    (id !== "requests" && id !== "bandwidth" && id !== "latency") ||
    (granularity !== "hourly" && granularity !== "daily")
  )
    return null
  const { point, select, open } = investigation
  const selected = point?.chart === id && point.granularity === granularity ? point : undefined
  const index = selected ? times.indexOf(selected.bucket) : -1
  const interval =
    index >= 0 ? bucketInterval(times, index, granularity, range, utcDays, raw) : null
  const metric = selected?.metric ?? (id === "latency" ? "avgRequestTime" : "totalRequests")
  const pick = (bucket: number | null, mode: TrafficPoint["metric"] = metric) => {
    if (bucket === null) {
      if (point) select()
      return
    }
    if (times.includes(bucket) && (selected?.bucket !== bucket || selected.metric !== mode))
      select({ chart: id, granularity, bucket, metric: mode })
  }
  const show = () => {
    if (!interval) return
    const { start, end, clipped } = interval
    open({
      start,
      end,
      clipped,
      status: metric === "status5xx" ? 5 : undefined,
      slowest: metric === "avgRequestTime",
    })
  }
  return {
    bucket: interval ? selected?.bucket : undefined,
    pick,
    show,
    controls: interval && selected && (
      <Tabs
        data-request-actions=""
        value={metric}
        onValueChange={(value) => pick(selected.bucket, value as TrafficPoint["metric"])}
        className="mt-2 flex-wrap items-center border-t pt-3 text-xs data-[orientation=horizontal]:flex-row"
      >
        <span className="mr-auto font-medium tabular-nums">
          {dates.formatRange(interval.start, interval.end)}
        </span>
        <TabsList aria-label="Request order and status" className="phone:w-full">
          {modes.map(([key, label]) => (
            <TabsTrigger key={key} value={key}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent
          value={metric}
          tabIndex={-1}
          className="flex flex-none items-center gap-1 phone:w-full"
        >
          <Button
            size="sm"
            variant="outline"
            data-show-requests=""
            className="phone:h-11 phone:flex-1 phone:scroll-mb-3"
            onClick={show}
          >
            Show requests
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="phone:h-11"
            onClick={() => {
              frame.current?.focus({ preventScroll: true })
              pick(null)
            }}
          >
            Clear
          </Button>
        </TabsContent>
      </Tabs>
    ),
  }
}
