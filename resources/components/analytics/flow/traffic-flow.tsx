import { useId, useLayoutEffect, useRef } from "react"
import { formatLogCount } from "../chart-utils"
import { ArrowUpRight, ChevronRight, CornerDownRight, X } from "lucide-react"
import { useNarrowLayout } from "@/components/data/narrow-layout"
import { RequestRow } from "@/components/dashboard/request-preview"
import { ErrorBanner } from "@/components/error-banner"
import { IpMarksProvider } from "@/components/ip-actions/ip-label"
import { Button } from "@/components/ui/button"
import { Card, CardTitle } from "@/components/ui/card"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Skeleton } from "@/components/ui/skeleton"
import type { TrafficFlowResponse } from "@/generated/api/types.gen"
import { useMediaQuery } from "@/hooks/use-media-query"
import { usePhoneLayout } from "@/hooks/use-phone-map"
import { useRecordLink } from "@/hooks/use-record-link"
import { accessLogParams, decodeAccessLogsSearch } from "@/lib/access-logs-search"
import { useAnalyticsFilters } from "@/lib/analytics-filters-context"
import { formatNumber } from "@/lib/api"
import { useCardCharts } from "@/lib/card-charts"
import { statusColor } from "@/lib/color-vision"
import { accessRecordSearch } from "@/lib/error-log-links"
import { useTimeRange } from "@/lib/time-range-context"
import { observeSettledResize } from "@/lib/layout-transition"
import { usePreviewRequests, useTrafficFlow } from "@/lib/queries"
import { formatTableTime, useTimeFormat } from "@/lib/table-view"
import { Picker, Presets, labels, type Controls } from "./controls"
import { Diagram, Glyph, label, threeColumns } from "./diagram"
import { FlowSkeleton } from "./flow-skeleton"
import { flowDimensions } from "@/lib/analytics-search"
import { logSearch, share, summarize, type Pins } from "./model"

function Latest({
  search,
  updatedAt,
}: {
  search: ReturnType<typeof logSearch>
  updatedAt: number
}) {
  const [timeFormat] = useTimeFormat()
  const { openOnRoute } = useRecordLink()
  const { data, isError, refetch } = usePreviewRequests(
    {
      ...accessLogParams(decodeAccessLogsSearch(search)),
      fromTimestamp: search.logWindow.from,
      toTimestamp: search.logWindow.to,
      currentPage: 1,
      pageSize: 5,
      sortField: "timestamp",
      sortOrder: "desc",
    },
    true,
    { refreshKey: updatedAt, keepPrevious: true },
  )
  if (isError && !data)
    return (
      <div className="space-y-3">
        <ErrorBanner title="Could not load the latest requests" />
        <Button variant="outline" onClick={() => void refetch()}>
          Retry
        </Button>
      </div>
    )
  if (!data) return <Skeleton className="h-40" />
  if (!data.items.length)
    return (
      <p className="text-sm text-muted-foreground">No matching requests remain in Access Logs.</p>
    )
  const logWindow =
    data.sent?.fromTimestamp && data.sent.toTimestamp
      ? { from: data.sent.fromTimestamp, to: data.sent.toTimestamp }
      : search.logWindow
  return (
    <section>
      <h3 className="mb-2 font-semibold">Latest requests</h3>
      <IpMarksProvider>
        <ul className="divide-y border-y">
          {data.items.map((row) => (
            <li key={row.id}>
              <RequestRow
                row={row}
                time={formatTableTime(row.timestamp, timeFormat)}
                onOpen={() =>
                  openOnRoute("/access-logs", { ...search, logWindow, ...accessRecordSearch(row) })
                }
              />
            </li>
          ))}
        </ul>
      </IpMarksProvider>
    </section>
  )
}

export function TrafficFlow(props: Controls) {
  const { data, isError, refetch, dataUpdatedAt } = useTrafficFlow()
  const [ref, narrow] = useNarrowLayout<HTMLDivElement>(660)
  const compact = usePhoneLayout() || narrow
  if (isError && !data)
    return (
      <div className="space-y-3">
        <ErrorBanner title="Could not load traffic flow" />
        <Button variant="outline" onClick={() => void refetch()}>
          Retry
        </Button>
      </div>
    )
  return (
    <>
      {isError && <ErrorBanner title="Traffic flow could not refresh. Showing the last result." />}
      <Card ref={ref} className="gap-3 px-6 py-4 tabular-nums phone:gap-2.5 phone:px-2.5">
        {data ? (
          <Flow
            {...props}
            compact={compact}
            narrow={narrow}
            data={data}
            updatedAt={dataUpdatedAt}
          />
        ) : (
          <FlowSkeleton state={props.state} compact={compact} narrow={narrow} />
        )}
      </Card>
    </>
  )
}

function Flow({
  state,
  change,
  compact,
  narrow,
  data,
  updatedAt,
}: Controls & { compact: boolean; narrow: boolean; data: TrafficFlowResponse; updatedAt: number }) {
  const panelId = useId()
  const [waves, setWaves] = useCardCharts("traffic-flow-waves")
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)")
  const [timeFormat] = useTimeFormat()
  const { range, customRange } = useTimeRange()
  const { filters } = useAnalyticsFilters()
  const { openOnRoute } = useRecordLink()
  const { axes, pins, side, hideOther } = state
  const { cells, layout, group, rows, total, baseline, target, breakdown, top, outOf } = summarize(
    data.cells,
    state,
  )
  const search = logSearch(data, filters, state)
  const active = flowDimensions.filter((axis) => pins[axis] !== undefined)
  const done = axes.every((axis) => pins[axis] !== undefined)
  const showDiagram = total > 0
  const panelLabel =
    narrow && showDiagram
      ? labels[axes[side]] + " to " + labels[axes[side + 1]]
      : !compact
        ? (layout?.name ?? "Custom layout")
        : undefined
  const selection = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = selection.current
    const chips = box?.firstElementChild
    if (!box || !(chips instanceof HTMLElement)) return
    // A longer chip can wrap onto another line and move the chart on a phone.
    box.style.height = chips.offsetHeight + "px"
    return observeSettledResize(chips, {
      onResize: ({ height }) => {
        box.style.height = height + "px"
      },
    })
  }, [])
  const logsButton = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const pick = (patch: Pins) => {
    restoreFocus.current = !!document.activeElement?.matches(":focus-visible")
    change({ ...state, pins: { ...pins, ...patch } })
  }
  // A selected band or the last chip can disappear on the next render.
  useLayoutEffect(() => {
    if (restoreFocus.current && document.activeElement === document.body)
      logsButton.current?.focus()
    restoreFocus.current = false
  }, [state])
  const count = (hits: number) =>
    compact && hits >= 10000 ? formatLogCount(hits) : formatNumber(hits)
  const view = () => openOnRoute("/access-logs", search)
  const groupName = group === "asn" ? "ASN" : group
  const focused = pins[group] !== undefined || top?.matching === outOf
  const response = target === "other" ? "other statuses" : target
  const columns = compact
    ? "grid-cols-[minmax(0,1fr)_22%_16%_17%_12px]"
    : "grid-cols-[minmax(0,2fr)_1fr_2fr_0.8fr_0.8fr_20px]"
  const hosts = new Set(rows.map((row) => row.host))
  return (
    <>
      <div className="grid grid-cols-[1fr_auto] items-center gap-x-2 border-b pb-3 max-[365px]:grid-cols-1 max-[365px]:pb-1">
        <CardTitle>Traffic flow</CardTitle>
        <div className="flex items-center gap-5 text-[13px] text-muted-foreground max-[365px]:row-start-3 max-[365px]:justify-between phone:text-xs min-[365px]:max-sm:-my-2.5 sm:row-span-2">
          <label className="flex min-h-10 cursor-pointer items-center gap-2">
            Show Other
            <Switch
              checked={!hideOther}
              onCheckedChange={(show) => change({ ...state, hideOther: show ? undefined : true })}
            />
          </label>
          {showDiagram && (
            <label className="flex min-h-10 cursor-pointer items-center gap-2 has-disabled:cursor-default">
              Waves
              <Switch
                checked={waves && !reducedMotion}
                onCheckedChange={setWaves}
                disabled={reducedMotion}
                aria-describedby={reducedMotion ? panelId + "-motion" : undefined}
              />
            </label>
          )}
        </div>
        <div
          role="status"
          className="col-start-1 mt-1 text-[13px] text-muted-foreground phone:text-xs max-sm:col-span-full"
        >
          <strong className="font-semibold text-foreground">
            {formatNumber(total)} {total === 1 ? "request" : "requests"}
          </strong>
          {active.length > 0 && baseline > 0
            ? " · " + share(total, baseline) + " of " + formatNumber(baseline)
            : hideOther
              ? " shown"
              : hosts.has(null) || !total
                ? " in Access Logs"
                : " across " + hosts.size + (hosts.size === 1 ? " host" : " hosts")}
        </div>
        {showDiagram && (
          <p className="col-span-full mt-1 text-[13px] text-muted-foreground phone:text-xs">
            Wider bands mean more requests. Select a label or band to narrow the flow.
          </p>
        )}
        {showDiagram && reducedMotion && (
          <p id={panelId + "-motion"} className="col-span-full mt-1 text-xs text-muted-foreground">
            Your reduced motion setting turns off waves.
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {compact ? (
          <Picker state={state} change={change} layout={layout} />
        ) : (
          <Presets panelId={panelId} state={state} change={change} layout={layout} />
        )}
        <Button
          ref={logsButton}
          variant="outline"
          disabled={!total}
          onClick={view}
          className="text-[13px]"
        >
          Access Logs <ArrowUpRight />
        </Button>
      </div>
      <div ref={selection} className="flow-selection -mt-3 overflow-clip phone:-mt-2.5">
        <div>
          {active.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 pt-3 phone:pt-2.5">
              {active.map((axis) => (
                <button
                  key={axis}
                  className="flex min-h-8 max-w-full items-center gap-2 rounded-md border border-primary/30 bg-primary/10 px-2 py-1 text-xs text-primary wrap-anywhere pointer-coarse:min-h-10"
                  onClick={() => pick({ [axis]: undefined })}
                >
                  <span className="shrink-0 text-muted-foreground">{labels[axis]}</span>
                  {label(axis, pins[axis]!, axis === "status")}
                  <X className="size-3 shrink-0" />
                  <span className="sr-only">Remove</span>
                </button>
              ))}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => pick(Object.fromEntries(active.map((axis) => [axis, undefined])))}
              >
                Clear
              </Button>
            </div>
          )}
        </div>
      </div>
      {narrow ? (
        showDiagram && (
          <Tabs
            value={String(side)}
            onValueChange={(value) => change({ ...state, side: value === "0" ? 0 : 1 })}
          >
            <TabsList aria-label="Visible columns" className="w-full">
              {([0, 1] as const).map((position) => (
                <TabsTrigger
                  aria-controls={panelId}
                  key={position}
                  value={String(position)}
                  className="px-1 text-xs"
                >
                  {labels[axes[position]]} → {labels[axes[position + 1]]}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        )
      ) : compact ? (
        showDiagram && (
          <div
            className="grid border-b pb-2 text-xs font-medium text-muted-foreground"
            style={{ gridTemplateColumns: threeColumns }}
          >
            {axes.map((axis, index) => (
              <span key={axis} className="px-2" style={{ gridColumn: 2 * index + 1 }}>
                {labels[axis]}
              </span>
            ))}
          </div>
        )
      ) : (
        <div className="flex justify-between">
          {axes.map((_, index) => (
            <Picker key={index} state={state} change={change} index={index} />
          ))}
        </div>
      )}
      <div
        id={panelId}
        role={panelLabel ? "tabpanel" : undefined}
        aria-label={panelLabel}
        className="flex flex-col gap-3 phone:gap-2.5"
      >
        {!total ? (
          <p className="py-16 text-center text-muted-foreground">
            {data.cells.length > 0 &&
            active.some((axis) => !data.cells.some((row) => row[axis] === pins[axis]))
              ? "A selected group is no longer listed. Clear the selection to see the current groups."
              : hideOther &&
                  data.cells.some((row) => active.every((axis) => row[axis] === pins[axis]))
                ? "No requests match with Other hidden. Turn on Show Other or change the selection."
                : "No requests in Access Logs match this selection."}
          </p>
        ) : (
          <>
            <Diagram
              waves={waves && !reducedMotion}
              reduced={reducedMotion}
              compact={compact}
              axes={narrow ? axes.slice(side, side + 2) : axes}
              side={narrow ? side : 0}
              cells={cells}
              rows={rows}
              total={total}
              pins={pins}
              pick={pick}
            />
            <div className="flex items-center gap-2 rounded-lg border bg-muted/50 px-3 py-2 text-[13px] phone:px-2 phone:text-xs">
              {!compact && <CornerDownRight size={16} className="shrink-0 text-primary" />}
              <p className="flex-1 wrap-anywhere">
                <strong>{label(group, top.key)}</strong>{" "}
                {group === "server" ? "logged" : group === "host" ? "returned" : "accounted for"}{" "}
                <strong>
                  {formatNumber(top.matching)} {focused ? "" : "of " + formatNumber(outOf) + " "}
                </strong>
                {target === "other" ? "responses outside 2xx to 5xx" : target + " responses"} (
                {share(top.matching, focused ? top.hits : outOf)}
                {focused ? " of its requests" : ""}).
              </p>
              {!done && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-primary phone:max-w-24 phone:text-xs phone:whitespace-normal"
                  onClick={() =>
                    !pins.status
                      ? pick({ status: target })
                      : pins[group] === undefined
                        ? pick({ [group]: top.key })
                        : view()
                  }
                >
                  {!pins.status
                    ? "Trace " + response
                    : pins[group] === undefined
                      ? "Focus " + groupName
                      : "View logs"}
                </Button>
              )}
            </div>
            {done ? (
              <Latest
                key={JSON.stringify({
                  ...search,
                  status: pins.status,
                  hideOther,
                  logWindow: undefined,
                  range,
                  customRange,
                })}
                search={search}
                updatedAt={updatedAt}
              />
            ) : (
              <section>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-1">
                  <h3 className="text-[15px] font-semibold">
                    {pins.status ? (target === "other" ? "Other statuses" : target) : "Responses"}{" "}
                    by {groupName}
                  </h3>
                  {!compact && (
                    <span className="text-xs text-muted-foreground">
                      {formatTableTime(data.startDate, timeFormat)} to{" "}
                      {formatTableTime(data.endDate, timeFormat)}
                    </span>
                  )}
                </div>
                <div
                  className={
                    "grid items-center gap-1 pb-2 text-right text-[11px] tracking-wide text-muted-foreground uppercase phone:text-[10px] " +
                    columns
                  }
                >
                  <span className="text-left">{labels[group]}</span>
                  <span>All hits</span>
                  {!compact && <span className="pl-8 text-left">Response mix</span>}
                  <span>{target}</span>
                  <span>Rate</span>
                </div>
                {breakdown.map(({ key, hits, matching, mix }) => (
                  <button
                    key={JSON.stringify(key)}
                    className={
                      "grid min-h-10 w-full items-center gap-1 border-t py-1 text-right text-[13px] font-medium hover:bg-muted disabled:text-muted-foreground phone:min-h-11 phone:text-xs " +
                      columns
                    }
                    aria-label={
                      label(group, key) +
                      ", " +
                      formatNumber(matching) +
                      " " +
                      response +
                      " of " +
                      formatNumber(hits) +
                      " requests, " +
                      share(matching, hits)
                    }
                    disabled={!matching}
                    onClick={() => pick({ [group]: key, status: target })}
                  >
                    <span className="flex min-w-0 items-center gap-1.5 py-1 text-left wrap-anywhere">
                      <Glyph axis={group} value={key} compact={compact} />
                      {label(group, key)}
                    </span>
                    <span>{count(hits)}</span>
                    {!compact && (
                      <span
                        className="mx-8 flex h-2 overflow-hidden rounded-full"
                        title={mix
                          .map((part) => part.status + " " + formatNumber(part.hits))
                          .join(", ")}
                      >
                        {mix.map((part) => (
                          <span
                            key={part.status}
                            style={{
                              width: (100 * part.hits) / hits + "%",
                              background: statusColor(part.status),
                            }}
                          />
                        ))}
                      </span>
                    )}
                    <span
                      style={{
                        color:
                          target !== "other" && matching
                            ? `var(--status-${target}-text)`
                            : undefined,
                      }}
                    >
                      {count(matching)}
                    </span>
                    <span>{share(matching, hits)}</span>
                    <ChevronRight className="size-3 text-muted-foreground" />
                  </button>
                ))}
              </section>
            )}
          </>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Traffic flow uses requests still available in Access Logs. For countries, networks, hosts
        and servers, Other includes missing values and anything outside the top five by request
        count. For HTTP status, Other includes codes below 200 or above 599.
      </p>
    </>
  )
}
