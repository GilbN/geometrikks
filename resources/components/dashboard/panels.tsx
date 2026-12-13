import { StatSparkline } from "./stat-sparkline"
import type { ReactNode } from "react"
import { ArrowUpRight, ChevronRight } from "lucide-react"
import { Link } from "@tanstack/react-router"
import { Card } from "@/components/ui/card"
import { ErrorBanner } from "@/components/error-banner"
import { formatNumber, type PeriodSummary } from "@/lib/api"
import { cn } from "@/lib/utils"
import { deltaDirection, FLAT_DELTA_LABEL } from "@/lib/stat-delta"
import { responseMix, type OpenPreview, type Interval } from "./traffic-series"

export function Panel({
  title,
  action,
  children,
  className,
}: {
  title: ReactNode
  action?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <Card className={cn("min-w-0 gap-4 p-5 phone:gap-3 phone:p-4", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold tracking-tight">{title}</h2>
        {action}
      </div>
      {children}
    </Card>
  )
}

export function Jump({
  to,
  children,
}: {
  to: "/map" | "/security" | "/analytics" | "/access-logs"
  children: ReactNode
}) {
  return (
    <Link
      to={to}
      className="tap-area inline-flex shrink-0 items-center gap-1 text-[13px] font-medium text-primary hover:underline"
    >
      {children}
      <ArrowUpRight className="size-3.5" />
    </Link>
  )
}

export function LocalError({ title, retry }: { title: string; retry: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ErrorBanner className="min-w-0 flex-1 p-2" title={title} />
      <button
        aria-label={"Retry " + title}
        className="tap-area text-sm font-medium text-primary"
        onClick={() => retry()}
      >
        Retry
      </button>
    </div>
  )
}

export function share(count: number, total: number) {
  return total
    ? ((count * 100) / total).toLocaleString(undefined, { maximumFractionDigits: 2 }) + "%"
    : "n/a"
}
export function trend(value: number | null | undefined, baseline: number | null | undefined) {
  if (!baseline || value == null) return null
  if (deltaDirection(value) === "flat") return FLAT_DELTA_LABEL
  return (value > 0 ? "+" : "") + value.toFixed(1) + "%"
}
export function Responses({
  period,
  range,
  preview,
  compact = false,
}: {
  period: PeriodSummary
  range: Interval
  preview?: OpenPreview
  compact?: boolean
}) {
  const rows = responseMix(period)
  const parts = rows.map(({ code, count, color, label }) => {
    const Tag = code && preview ? "button" : "span"
    return (
      <Tag
        key={code}
        className={cn(
          "flex flex-wrap items-center gap-x-1.5 rounded-md text-left",
          compact ? "min-h-9 text-xs" : "min-h-11 w-full border-b py-2 text-[13px] last:border-0",
          Tag === "button" && "hover:[&>strong]:underline underline-offset-2",
        )}
        onClick={code && preview ? () => preview({ ...range, status: code }) : undefined}
      >
        <span className="size-2 rounded-full" style={{ background: color }} />
        <span>
          {code ? code + "xx" : "Other"}
          {!compact && !!code ? " " + label : ""}
        </span>
        <strong className={cn("font-medium", !compact && "ml-auto")}>{formatNumber(count)}</strong>
        {!compact && (
          <span className="w-16 text-right text-muted-foreground">
            {share(count, period.totalRequests)}
          </span>
        )}
        {!compact && Tag === "button" && <ChevronRight className="size-4" />}
      </Tag>
    )
  })
  if (!compact) return <div>{parts}</div>
  return (
    <div className="mt-auto">
      <div className="flex h-1.5 gap-0.5 overflow-hidden rounded-sm bg-muted">
        {rows
          .filter((r) => r.count > 0)
          .map((r) => (
            <span key={r.code} className="min-w-1" style={{ flex: r.count, background: r.color }} />
          ))}
      </div>
      <div className="flex flex-wrap justify-between gap-x-2">{parts}</div>
    </div>
  )
}

export const metricColors = {
  success: "text-emerald-700 dark:text-emerald-400",
  info: "text-blue-700 dark:text-blue-400",
  warning: "text-amber-700 dark:text-amber-400",
  danger: "text-red-700 dark:text-red-400",
}

export function MetricRow({
  name,
  value,
  valueDetail,
  detail,
  values,
  info,
  color,
  lineColor = color,
}: {
  name: ReactNode
  value: string
  valueDetail?: string
  detail: ReactNode
  values?: number[]
  info?: ReactNode
  color?: string
  lineColor?: string
}) {
  const hasChart = values && values.length > 1
  return (
    <div
      className={cn(
        "min-h-[66px] grow items-center justify-between gap-x-4 gap-y-1 py-3",
        valueDetail
          ? "relative col-span-full grid grid-cols-subgrid"
          : "flex flex-wrap border-b last:border-0 @min-[480px]:grid @min-[480px]:grid-cols-[32%_minmax(0,1fr)_fit-content(45%)]",
      )}
    >
      <div className={cn("min-w-0 flex-1 basis-32", !hasChart && "@min-[480px]:contents")}>
        <div className="flex items-center gap-2 text-[13px] font-medium">
          {name}
          {info}
        </div>
        <p className="text-xs text-muted-foreground">{detail}</p>
      </div>
      {hasChart && (
        <StatSparkline
          values={values}
          className={cn(
            "h-8 w-full @max-[480px]:order-last @max-[480px]:col-span-full @min-[480px]:h-10",
            lineColor,
          )}
        />
      )}
      <div
        className={cn(
          "min-w-0 text-right wrap-anywhere @min-[480px]:min-w-[max(6.5rem,15cqi)]",
          valueDetail && "pointer-fine:relative pointer-fine:z-10",
        )}
      >
        <strong className={cn("block text-lg font-semibold tracking-tight", color)}>{value}</strong>
        {valueDetail && <span className="block text-xs text-muted-foreground">{valueDetail}</span>}
      </div>
    </div>
  )
}
