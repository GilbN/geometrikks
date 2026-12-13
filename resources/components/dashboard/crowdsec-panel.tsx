import { useEffect, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Shield, ChevronRight } from "lucide-react"
import { Skeleton } from "@/components/ui/skeleton"
import { DecisionBadge } from "@/components/crowdsec/decision-badge"
import { IpLabel } from "@/components/ip-actions/ip-label"
import {
  AlertDayBars,
  DecisionBreakdown,
  LapiPill,
  ScenarioBar,
  SummaryScenarioLabel,
  useOpenAlertDay,
  useOpenDecisions,
} from "@/components/security/security-summary"
import { useIpInspectorActions } from "@/lib/ip-inspector"
import { useLocalDateKey } from "@/hooks/use-local-date-key"
import { useTimeRange } from "@/lib/time-range-context"
import { formatNumber } from "@/lib/api"
import { alertTotalText, scenarioRow, surgeCounts } from "@/lib/security-summary"
import {
  overviewReadFailed,
  queryKeys,
  useCrowdsecStatus,
  useCrowdsecLiveUpdates,
  useCrowdsecStats,
  useCrowdsecAlertsPerDay,
  useCrowdsecDecisions,
} from "@/lib/queries"
import { ReadError } from "./availability"
import { Jump, Panel, LocalError } from "./panels"

// Match the first Local page in DecisionsTable so both views share invalidation.
const localPage = { currentPage: 1, pageSize: 10 }
function BannedIp({ since }: { since: number }) {
  const { open } = useIpInspectorActions()
  const query = useCrowdsecDecisions(localPage)
  if (overviewReadFailed(query)) return <ReadError source="decisions" retry={query.refetch} />
  const ban =
    query.dataUpdatedAt >= since &&
    query.data?.items.find(
      (group) => group.scope === "Ip" && group.type === "ban" && (group.requestCount24h ?? 0) > 0,
    )
  if (!ban) return null
  return (
    <button className="pulse-action" onClick={() => open(ban.ip)}>
      <span className="min-w-0 space-y-1">
        <span className="flex flex-wrap items-center gap-2 wrap-anywhere">
          <IpLabel ip={ban.ip} />
          <DecisionBadge type="ban" insideButton>
            Banned
          </DecisionBadge>
        </span>
        <span className="block text-xs text-muted-foreground">
          {formatNumber(ban.requestCount24h ?? 0)} requests seen in 24h, including before the ban
        </span>
      </span>
      <ChevronRight className="size-4 shrink-0" />
    </button>
  )
}

function usePhonePriority(phone: boolean, settled: boolean, priority: boolean) {
  const { lastRefresh } = useTimeRange()
  const [order, setOrder] = useState<{ refresh: number; first: boolean }>()
  const locked = order?.refresh === lastRefresh
  useEffect(() => {
    if (!phone || locked) return
    const freeze = () => setOrder({ refresh: lastRefresh, first: priority })
    document.addEventListener("pointerdown", freeze, true)
    document.addEventListener("keydown", freeze, true)
    document.addEventListener("scroll", freeze, true)
    return () => {
      document.removeEventListener("pointerdown", freeze, true)
      document.removeEventListener("keydown", freeze, true)
      document.removeEventListener("scroll", freeze, true)
    }
  }, [phone, locked, lastRefresh, priority])
  if (phone && !locked && settled) setOrder({ refresh: lastRefresh, first: priority })
  return phone && (locked ? order.first : priority)
}

export function useCrowdsecRecovery() {
  const status = useCrowdsecStatus()
  const client = useQueryClient()
  const connected = status.isSuccess && status.data.enabled && status.data.lapiReachable
  const [recovery, setRecovery] = useState({ down: false, since: 0 })
  if (!status.isPending && !connected && !recovery.down) setRecovery({ down: true, since: 0 })
  if (connected && recovery.down) setRecovery({ down: false, since: status.dataUpdatedAt })
  const since = recovery.since
  useEffect(() => {
    if (!since) return
    // Polling can report recovery without a socket frame. The alert cache may still be fresh.
    const keys = queryKeys.crowdsec
    for (const key of [keys.stats, keys.alertsPerDay(7), keys.decisions(localPage)]) {
      const state = client.getQueryState(key)
      if (state && state.dataUpdatedAt < since)
        void client.invalidateQueries({ queryKey: key, exact: true }, { cancelRefetch: false })
    }
  }, [client, since])
  return { status, connected, since }
}

export function useOverviewSecurity(
  phone: boolean,
  recovery: ReturnType<typeof useCrowdsecRecovery>,
  traffic: "loading" | "missing" | "ready",
) {
  const { status, connected, since } = recovery
  useCrowdsecLiveUpdates()
  const today = useLocalDateKey()
  const disabled = status.isSuccess && !status.data.enabled
  const canReadAlerts = connected && status.data?.writeEnabled === true
  const alerts = useCrowdsecAlertsPerDay(7, canReadAlerts)
  const counts =
    canReadAlerts && alerts.isSuccess && alerts.dataUpdatedAt >= since ? alerts.data : undefined
  const surge = counts && surgeCounts(counts.days, today, counts.capped)
  const priority = !!surge || (connected && traffic === "missing")
  const first = usePhonePriority(
    phone,
    priority ||
      (traffic !== "loading" &&
        !status.isPending &&
        (!canReadAlerts || !!counts || overviewReadFailed(alerts))),
    priority,
  )
  return {
    phone,
    first,
    status,
    connected,
    disabled,
    canReadAlerts,
    counts,
    surge,
    today,
    since,
    alerts,
  }
}
type Security = ReturnType<typeof useOverviewSecurity>

export function CrowdsecPanel({ security }: { security: Security }) {
  const { status, connected } = security
  return (
    <Panel
      title={
        <span className="flex items-center gap-2">
          <Shield className="size-5 text-primary" />
          CrowdSec
        </span>
      }
      action={
        connected ? (
          <LapiPill
            status={status.data}
            showReadOnly
            className="h-6 gap-1.5 px-2.5 text-[11.5px]"
          />
        ) : (
          <span className="text-xs text-muted-foreground">
            {overviewReadFailed(status)
              ? "Status unknown"
              : status.isPending
                ? "Checking…"
                : "Offline"}
          </span>
        )
      }
    >
      {connected ? (
        <Connected security={security} />
      ) : status.isPending && !overviewReadFailed(status) ? (
        <Skeleton className="h-36" />
      ) : (
        <>
          {overviewReadFailed(status) ? (
            <ReadError source="crowdsec" retry={status.refetch} />
          ) : (
            <LocalError title="CrowdSec is unreachable" retry={status.refetch} />
          )}
          <Jump to="/security">Security</Jump>
        </>
      )}
    </Panel>
  )
}

function Connected({ security }: { security: Security }) {
  const { today, counts, surge, phone, canReadAlerts, alerts, since } = security
  const stats = useCrowdsecStats()
  const data = stats.isSuccess && stats.dataUpdatedAt >= since ? stats.data : undefined
  const top = data?.topScenarios[0]
  const total = data ? formatNumber(data.total) : ""
  const openDecisions = useOpenDecisions()
  const openDay = useOpenAlertDay(today)
  return (
    <>
      <div className="grid flex-1 grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-center gap-3 text-[13px] phone:grid-cols-1 phone:text-xs">
        {overviewReadFailed(stats) ? (
          <ReadError source="stats" retry={stats.refetch} />
        ) : data ? (
          <div className="relative @container min-w-0">
            <button
              className="group/decisions flex w-full flex-col gap-1 rounded-lg text-left after:absolute after:inset-0 phone:flex-row phone:items-center phone:justify-between"
              onClick={() => openDecisions("")}
            >
              <span className="text-muted-foreground group-hover/decisions:text-foreground">
                Active decisions <ChevronRight aria-hidden className="inline size-3.5" />
              </span>
              <span className="flex flex-wrap items-baseline gap-x-2 text-[26px] phone:text-2xl">
                <strong
                  className="font-semibold tracking-tight tabular-nums"
                  style={{
                    fontSize: `min(1em, calc(100cqi / ${total.length * 0.65}))`,
                  }}
                >
                  {total}
                </strong>
                <span className="text-xs text-muted-foreground phone:hidden">All origins</span>
              </span>
            </button>
            <DecisionBreakdown stats={data} />
          </div>
        ) : (
          <Skeleton className="h-24" />
        )}
        <div className="min-w-0 border-l pl-3 phone:border-t phone:border-l-0 phone:pt-3 phone:pl-0">
          {!canReadAlerts ? (
            <span className="text-muted-foreground">Alert history needs machine credentials.</span>
          ) : overviewReadFailed(alerts) ? (
            <ReadError source="alerts" retry={alerts.refetch} />
          ) : !counts ? (
            <Skeleton className="h-24" />
          ) : (
            <>
              <div className="flex flex-wrap justify-between gap-1">
                <span className="text-muted-foreground">Alerts · 7 days</span>
                <b>{alertTotalText(counts.total, counts.capped)}</b>
              </div>
              <AlertDayBars counts={counts} todayKey={today} openDay={openDay} />
              {counts.capped && (
                <p className="text-xs">Only the latest 2,000 alerts are counted.</p>
              )}
              {!counts.days.some((day) => day.date === today) && (
                <p className="text-xs">Waiting for today's alerts.</p>
              )}
            </>
          )}
        </div>
      </div>
      {surge && (
        <button
          className="rounded-lg bg-amber-500/15 p-3 text-left text-sm font-medium"
          onClick={() => openDay(today)}
        >
          {formatNumber(surge.current)} alerts today, up from {formatNumber(surge.previous)}{" "}
          yesterday <ChevronRight className="inline size-4" />
        </button>
      )}
      {!phone && top && (
        <button className="pulse-action" onClick={() => openDecisions(top.scenario)}>
          <span className="min-w-0 flex-1">
            <span className="mb-1 flex flex-wrap justify-between gap-1 text-muted-foreground">
              Top scenario{" "}
              <span className="font-semibold tabular-nums text-foreground">
                {formatNumber(top.count)} of {total} {data.total === 1 ? "decision" : "decisions"}
              </span>
            </span>
            <span className="flex items-center gap-1.5">
              <SummaryScenarioLabel row={scenarioRow(top.scenario)} wrap />
            </span>
            <ScenarioBar count={top.count} maximum={data.total} />
          </span>
          <ChevronRight className="size-4 shrink-0" />
        </button>
      )}
      {!phone && <BannedIp since={since} />}
      <div className="mt-auto flex justify-end">
        <Jump to="/security">Security</Jump>
      </div>
    </>
  )
}
