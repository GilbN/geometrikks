/**
 * The /summary-backed sections of the Overview page. Each one renders its
 * header plus either skeletons or cards in the same grid, so the page has
 * the same shape while loading as when loaded and nothing jumps when a
 * sibling section (Traffic Origin, which has its own query) resolves at a
 * different time.
 */
import {
  Activity,
  Globe2,
  FileText,
  AlertTriangle,
  Clock,
  Zap,
  HardDrive,
  ArrowRightLeft,
  Users,
  CheckCircle2,
  XCircle,
  AlertCircle,
  CornerUpRight,
} from "lucide-react"

import {
  StatCard,
  StatCardSkeleton,
  StatGrid,
  sparklineProps,
} from "@/components/dashboard/statcard"
import { SectionHeader } from "@/components/section-header"
import { formatNumber, formatBytes, type SummaryResponse } from "@/lib/api"
import { formatDurationOrNa, timingCoverage, TIMING_HINT } from "@/lib/timing"
import type { CardSparklines, OverviewSparklines } from "@/lib/sparklines"

interface SectionProps {
  summary: SummaryResponse | undefined
  isLoading: boolean
  /** Span the values cover, e.g. "Last 24h" or "Last month". */
  rangeSubtitle: string
  /** Wording for a trend against the span before, e.g. "vs last 24h". */
  compareLabel: string
  sparklines: CardSparklines<OverviewSparklines>
  /** Page controls at the end of the first section's heading. */
  actions?: React.ReactNode
}

/** Header plus grid; skeletons while loading, nothing on error (the page
 *  shows one error card for all summary sections). */
function Section({
  title,
  actions,
  gridClassName,
  skeletons,
  sparklines,
  isLoading,
  children,
}: {
  title: string
  actions?: React.ReactNode
  gridClassName: string
  skeletons: number
  sparklines: boolean
  isLoading: boolean
  children: React.ReactNode | null
}) {
  if (!children && !isLoading) return null
  return (
    <>
      <SectionHeader actions={actions}>{title}</SectionHeader>
      <StatGrid className={gridClassName}>
        {children ??
          Array.from({ length: skeletons }, (_, i) => (
            <StatCardSkeleton key={i} sparkline={sparklines} />
          ))}
      </StatGrid>
    </>
  )
}

const calcPercent = (part: number, total: number) =>
  total > 0 ? ((part / total) * 100).toFixed(1) : "0"

export function TrafficOverviewSection({
  summary,
  isLoading,
  rangeSubtitle,
  sparklines,
  actions,
}: SectionProps) {
  const cur = summary?.currentPeriod
  const chg = summary?.percentChanges
  return (
    <Section
      title="Traffic Overview"
      actions={actions}
      gridClassName="lg:grid-cols-4"
      skeletons={4}
      sparklines={sparklines.shown}
      isLoading={isLoading}
    >
      {cur && (
        <>
          <StatCard
            title="Access Log Records"
            value={formatNumber(cur.totalRequests)}
            subtitle={rangeSubtitle}
            icon={Activity}
            {...sparklineProps(sparklines, "requests")}
            trend={{
              value: chg?.logRecords ?? null,
              positive: (chg?.logRecords ?? 0) >= 0,
            }}
          />
          <StatCard
            title="Geo Event Records"
            value={formatNumber(cur.totalGeoEvents)}
            subtitle={rangeSubtitle}
            icon={FileText}
            {...sparklineProps(sparklines, "geoEvents")}
            trend={{
              value: chg?.geoRecords ?? null,
              positive: (chg?.geoRecords ?? 0) >= 0,
            }}
          />
          <StatCard
            title="Unique Countries"
            value={formatNumber(cur.uniqueCountries)}
            subtitle="Active locations"
            icon={Globe2}
            {...sparklineProps(sparklines, "uniqueCountries")}
          />
          <StatCard
            title="Malformed Requests"
            value={formatNumber(cur.malformedRequests)}
            subtitle={rangeSubtitle}
            icon={AlertTriangle}
            trend={{
              value: chg?.malformedRate ?? null,
              positive: (chg?.malformedRate ?? 0) < 0,
            }}
          />
        </>
      )}
    </Section>
  )
}

export function HttpStatusSection({ summary, isLoading, compareLabel, sparklines }: SectionProps) {
  const cur = summary?.currentPeriod
  const chg = summary?.percentChanges
  return (
    <Section
      title="HTTP Status Codes"
      gridClassName="md:grid-cols-3 lg:grid-cols-5"
      skeletons={5}
      sparklines={sparklines.shown}
      isLoading={isLoading}
    >
      {cur && (
        <>
          <StatCard
            title="Success (2xx)"
            value={`${calcPercent(cur.status2xx, cur.totalRequests)}%`}
            subtitle={`${formatNumber(cur.status2xx)} requests`}
            icon={CheckCircle2}
            iconClassName="text-(color:--status-2xx)"
            valueClassName="text-(color:--status-2xx)"
            {...sparklineProps(sparklines, "successRate")}
            sparklineClassName="text-(color:--status-2xx)"
          />
          <StatCard
            title="Redirects (3xx)"
            value={formatNumber(cur.status3xx)}
            subtitle={`${calcPercent(cur.status3xx, cur.totalRequests)}% of requests`}
            icon={CornerUpRight}
            iconClassName="text-(color:--status-3xx)"
            valueClassName="text-(color:--status-3xx)"
            {...sparklineProps(sparklines, "status3xx")}
            sparklineClassName="text-(color:--status-3xx)"
          />
          <StatCard
            title="Client Errors (4xx)"
            value={formatNumber(cur.status4xx)}
            subtitle={`${calcPercent(cur.status4xx, cur.totalRequests)}% of requests`}
            icon={AlertCircle}
            iconClassName="text-(color:--status-4xx)"
            valueClassName="text-(color:--status-4xx)"
            {...sparklineProps(sparklines, "status4xx")}
            sparklineClassName="text-(color:--status-4xx)"
          />
          <StatCard
            title="Server Errors (5xx)"
            value={formatNumber(cur.status5xx)}
            subtitle={`${calcPercent(cur.status5xx, cur.totalRequests)}% of requests`}
            icon={XCircle}
            iconClassName="text-(color:--status-5xx)"
            valueClassName="text-(color:--status-5xx)"
            {...sparklineProps(sparklines, "status5xx")}
            sparklineClassName="text-(color:--status-5xx)"
          />
          <StatCard
            title="Unique IPs"
            value={formatNumber(cur.uniqueIps)}
            subtitle={chg?.uniqueIps != null ? compareLabel : "Active visitors"}
            icon={Users}
            {...sparklineProps(sparklines, "uniqueIps")}
            iconClassName="text-primary/70"
            valueClassName="text-primary"
            trend={{
              value: chg?.uniqueIps ?? null,
              positive: (chg?.uniqueIps ?? 0) >= 0,
            }}
          />
        </>
      )}
    </Section>
  )
}

function timingSubtitle(coverage: ReturnType<typeof timingCoverage>, whenFull: string): string {
  if (coverage.state === "empty") return "No requests in this range"
  if (coverage.state === "none") return TIMING_HINT
  if (coverage.state === "partial") return `From ${coverage.percent}% of requests`
  return whenFull
}

export function PerformanceSection({ summary, isLoading, compareLabel, sparklines }: SectionProps) {
  const cur = summary?.currentPeriod
  const chg = summary?.percentChanges
  const coverage = cur ? timingCoverage(cur.timedRequests, cur.totalRequests) : timingCoverage(0, 0)
  return (
    <Section
      title="Performance & Bandwidth"
      gridClassName="lg:grid-cols-4"
      skeletons={4}
      sparklines={sparklines.shown}
      isLoading={isLoading}
    >
      {cur && (
        <>
          <StatCard
            title="Avg Request Time"
            value={formatDurationOrNa(cur.avgRequestTime)}
            subtitle={timingSubtitle(
              coverage,
              chg?.avgRequestTime != null ? compareLabel : "Response time",
            )}
            icon={Clock}
            {...sparklineProps(sparklines, "avgRequestTime")}
            iconClassName="text-primary/70"
            trend={
              coverage.state === "empty" || coverage.state === "none"
                ? undefined
                : { value: chg?.avgRequestTime ?? null, positive: (chg?.avgRequestTime ?? 0) <= 0 }
            }
          />
          <StatCard
            title="Max Request Time"
            value={formatDurationOrNa(cur.maxRequestTime)}
            subtitle={timingSubtitle(coverage, "Peak latency")}
            icon={Zap}
            iconClassName="text-amber-500/70"
            valueClassName="text-amber-500"
            {...sparklineProps(sparklines, "maxRequestTime")}
            sparklineClassName="text-amber-500"
          />
          <StatCard
            title="Total Bandwidth"
            value={formatBytes(cur.totalBytesSent)}
            subtitle={chg?.bytesSent != null ? compareLabel : "Data transferred"}
            icon={HardDrive}
            {...sparklineProps(sparklines, "bytesSent")}
            iconClassName="text-primary/70"
            trend={{
              value: chg?.bytesSent ?? null,
              positive: (chg?.bytesSent ?? 0) >= 0,
            }}
          />
          <StatCard
            title="Avg Request Size"
            value={formatBytes(cur.avgBytesPerRequest)}
            subtitle="Per request"
            icon={ArrowRightLeft}
            {...sparklineProps(sparklines, "avgRequestSize")}
          />
        </>
      )}
    </Section>
  )
}
