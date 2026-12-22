import { LevelBadge } from "@/components/error-logs/level-badge"
import { Button } from "@/components/ui/button"
import { useRequestPreview, previewFocus } from "@/hooks/use-request-preview"
import { useAnalyticsFilters } from "@/lib/analytics-filters-context"
import type { RequestSelection } from "@/lib/request-investigation"
import {
  ArrowDownWideNarrow,
  ChevronRight,
  Clock3,
  FileWarning,
  Inbox,
  ListFilter,
  Timer,
} from "lucide-react"
import { CountryFlag } from "@/components/country-flag"
import { DetailSheet, useRecordWhileClosing } from "@/components/data/detail-sheet"
import { IpLabel, IpMarksProvider } from "@/components/ip-actions/ip-label"
import { Badge } from "@/components/ui/badge"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { useRecordLink } from "@/hooks/use-record-link"
import { formatNumber, type AccessLog, type ErrorLogLine } from "@/lib/api"
import { accessRecordSearch, errorLineSearch } from "@/lib/error-log-links"
import { useOverviewErrorLines, usePreviewRequests, useRuntimeSettings } from "@/lib/queries"
import { statusBadgeClass } from "@/lib/status-badge"
import { formatTableTime, useTimeFormat } from "@/lib/table-view"
import { usePollingHold } from "@/lib/time-range-context"
import { formatDurationOrNa } from "@/lib/timing"
import { LocalError } from "./panels"
import { bucketLabel, previewParams, requestSearch } from "./traffic-series"

export function RequestPreview() {
  const { preview, close, replace } = useRequestPreview()
  usePollingHold(!!preview)
  const shown = useRecordWhileClosing(preview, !!preview)
  const lineWindow = shown && "errorLines" in shown ? shown.errorLines : undefined
  const request = shown && "start" in shown ? shown : undefined
  const { filters, muted } = useAnalyticsFilters()
  const search = request && requestSearch(request, filters)
  const read = usePreviewRequests(search ? previewParams(search) : undefined, !!preview)
  const lines = useOverviewErrorLines(
    lineWindow && { fromTimestamp: lineWindow.from, toTimestamp: lineWindow.to },
    !!preview,
  )
  const total = lineWindow ? lines.data?.total : read.data?.total
  const { openOnRoute } = useRecordLink()
  function open(row?: AccessLog | ErrorLogLine) {
    previewFocus.remember(row ? String(row.id) : "all")
    if (lineWindow) {
      openOnRoute("/error-logs", {
        logWindow: lineWindow,
        tab: "lines",
        ...(row && errorLineSearch(row)),
      })
    } else if (search) {
      openOnRoute("/access-logs", { ...search, ...(row && accessRecordSearch(row)) })
    }
  }
  const Icon = lineWindow
    ? FileWarning
    : request?.slowest
      ? Timer
      : request?.status
        ? ListFilter
        : Clock3
  return (
    <DetailSheet
      open={!!preview}
      onOpenChange={(open) => {
        if (!open) close()
      }}
      historyEntry={false}
      title={
        <span className="flex items-center gap-2 text-lg font-semibold tracking-tight">
          <Icon aria-hidden className="size-5 shrink-0 text-primary" />
          {lineWindow
            ? "Error log lines"
            : request?.status
              ? request.status + "xx responses"
              : request?.slowest
                ? "Slowest requests"
                : "Latest requests"}
        </span>
      }
      description={
        shown && (
          <span className="mt-1 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-xs tracking-tight tabular-nums">
            <span>From</span>
            <span className="text-foreground">
              {bucketLabel("errorLines" in shown ? Date.parse(shown.errorLines.from) : shown.start)}
            </span>
            <span>{lineWindow ? "Through" : "Before"}</span>
            <span className="text-foreground">
              {bucketLabel("errorLines" in shown ? Date.parse(shown.errorLines.to) : shown.end)}
            </span>
          </span>
        )
      }
      footer={
        total ? (
          <Button
            className="w-full phone:min-h-11"
            ref={previewFocus.restore}
            data-return-action="all"
            onClick={() => open()}
          >
            View all {formatNumber(total)} in {lineWindow ? "Error Logs" : "Access Logs"}{" "}
            <ChevronRight aria-hidden />
          </Button>
        ) : undefined
      }
      returnFocus={() =>
        document.querySelector<HTMLElement>("[data-show-requests]") ??
        document.querySelector<HTMLElement>('#overview-views [aria-selected="true"]')
      }
    >
      {shown && (
        <div inert={!preview}>
          {"errorLines" in shown ? (
            <ErrorLines read={lines} muted={muted.flag} open={open} />
          ) : (
            <Requests
              selection={shown}
              read={read}
              open={open}
              setIncludeAllStatuses={(value) => replace({ ...shown, includeAllStatuses: value })}
            />
          )}
        </div>
      )}
    </DetailSheet>
  )
}

function Requests({
  selection,
  read,
  open,
  setIncludeAllStatuses,
}: {
  selection: RequestSelection
  read: ReturnType<typeof usePreviewRequests>
  open: (row: AccessLog) => void
  setIncludeAllStatuses: (value: boolean) => void
}) {
  const includeAllStatuses = !!selection.includeAllStatuses
  const { data, isError, isPending, refetch } = read
  const [timeFormat] = useTimeFormat()
  const days = useRuntimeSettings().data?.analytics.rawRetentionDays
  const limited = days != null && selection.start < Date.now() - days * 86400000
  return (
    <div className="space-y-3 text-sm tabular-nums">
      {(selection.clipped || limited) && (
        <div className="space-y-1 rounded-md bg-muted px-3 py-2 text-xs leading-relaxed text-muted-foreground">
          {selection.clipped && (
            <p>The chart counts the whole bucket. This list covers only the selected time range.</p>
          )}
          {limited && <p>Some requests may have expired. Raw logs are kept for {days} days.</p>}
        </div>
      )}
      {selection.slowest && (
        <label className="flex min-h-8 cursor-pointer items-center justify-between gap-2 text-[13px] font-medium phone:min-h-11">
          <span className="text-balance">
            Include requests with <span className="whitespace-nowrap">no response (0)</span> and{" "}
            <span className="whitespace-nowrap">WebSockets (101)</span>
          </span>
          <Switch checked={includeAllStatuses} onCheckedChange={setIncludeAllStatuses} />
        </label>
      )}
      {isPending ? (
        <div role="status" className="space-y-4">
          <span className="sr-only">Loading requests…</span>
          <Skeleton className="h-4 w-40" />
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-20" />
          ))}
        </div>
      ) : isError ? (
        <LocalError title="Could not load requests" retry={refetch} />
      ) : !data.items.length ? (
        <div className="flex flex-col items-center gap-3 py-10 text-center text-muted-foreground">
          <Inbox aria-hidden className="size-7" />
          <p>
            {selection.slowest && !includeAllStatuses
              ? "No matching requests. Try including statuses 0 and 101."
              : "No matching requests in this interval."}
          </p>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              <strong className="font-semibold text-foreground">
                {formatNumber(data.items.length)}
              </strong>{" "}
              of {formatNumber(data.total)} {data.total === 1 ? "request" : "requests"}
            </span>
            <span className="inline-flex items-center gap-1">
              <ArrowDownWideNarrow aria-hidden className="size-3.5" />
              {selection.slowest ? "Slowest first" : "Newest first"}
            </span>
          </div>
          <IpMarksProvider>
            <ul className="divide-y border-y">
              {data.items.map((row) => (
                <li key={row.id}>
                  <RequestRow
                    restoreFocus={previewFocus.restore}
                    row={row}
                    time={formatTableTime(row.timestamp, timeFormat)}
                    onOpen={() => open(row)}
                  />
                </li>
              ))}
            </ul>
          </IpMarksProvider>
        </>
      )}
    </div>
  )
}

export function RequestRow({
  restoreFocus,
  row,
  time,
  onOpen,
}: {
  restoreFocus?: typeof previewFocus.restore
  row: AccessLog
  time: string
  onOpen: () => void
}) {
  return (
    <button
      className="group/request flex w-full flex-col gap-2 rounded-md py-3.5 text-left wrap-anywhere outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
      ref={restoreFocus}
      data-return-action={restoreFocus ? row.id : undefined}
      onClick={onOpen}
    >
      <span className="flex w-full items-center gap-2">
        <Badge className={statusBadgeClass(row.statusCode)}>
          <span className="sr-only">HTTP </span>
          {row.statusCode}
        </Badge>
        <span className="min-w-0 font-mono text-xs font-semibold">
          {row.method ?? "Unknown method"}
        </span>
        <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-xs">
          <Timer aria-hidden className="size-3.5 text-muted-foreground" />
          {row.requestTime == null ? "Unmeasured" : formatDurationOrNa(row.requestTime)}
        </span>
        <ChevronRight
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground group-hover/request:text-foreground"
        />
      </span>
      <span className="w-full font-mono text-[13px] leading-relaxed">
        {row.host && <span className="text-muted-foreground">{row.host}</span>}
        <span className="underline-offset-2 group-hover/request:underline">
          {row.url ?? (row.host ? "" : "URL not recorded")}
        </span>
      </span>
      <span className="flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span className="flex min-w-0 items-center gap-1.5 text-foreground">
          <CountryFlag code={row.countryCode} name={row.countryName} standalone />
          <IpLabel ip={row.ipAddress} className="min-w-0" />
        </span>
        <time dateTime={row.timestamp}>{time}</time>
      </span>
    </button>
  )
}

function ErrorLines({
  read,
  muted,
  open,
}: {
  read: ReturnType<typeof useOverviewErrorLines>
  muted: boolean
  open: (row: ErrorLogLine) => void
}) {
  const [timeFormat] = useTimeFormat()
  if (read.isPending) return <Skeleton className="h-32" />
  if (read.isError) return <LocalError title="Could not load error lines" retry={read.refetch} />
  const { items, total } = read.data
  if (!total)
    return <p className="text-sm text-muted-foreground">No error lines remain in this interval.</p>
  return (
    <div className="space-y-3 text-sm tabular-nums">
      <div className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
        <span>
          {items.length} of {formatNumber(total)} {total === 1 ? "line" : "lines"}
          {muted && " · Muted IPs hidden"}
        </span>
        <span>Newest first</span>
      </div>
      <ul className="divide-y border-y">
        {items.map((row) => (
          <li key={row.id}>
            <button
              className="flex w-full flex-col gap-2 rounded-md py-3.5 text-left wrap-anywhere focus-visible:outline-2 focus-visible:outline-ring"
              ref={previewFocus.restore}
              data-return-action={row.id}
              onClick={() => open(row)}
            >
              <span className="flex w-full items-center gap-2 text-xs">
                <LevelBadge level={row.level} />
                <time className="ml-auto" dateTime={row.timestamp}>
                  {formatTableTime(row.timestamp, timeFormat)}
                </time>
                <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              </span>
              <span className="font-mono text-[13px]">{row.message}</span>
              <span className="text-xs text-muted-foreground">{row.host ?? row.server}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
