import { geoipLabel } from "@/lib/geoip"
import { Link } from "@tanstack/react-router"
import {
  Activity,
  CalendarClock,
  Database,
  Globe,
  MapPin,
  Network,
  Radio,
  ShieldCheck,
  ShieldUser,
  Trash2,
  TriangleAlert,
} from "lucide-react"
import { Fragment, useEffect, useRef, useState } from "react"
import {
  useCrowdsecStats,
  useCrowdsecStatus,
  useDatabaseInfo,
  useHealth,
  useInstances,
  useLogFiles,
  useMe,
  useDeleteServerLocation,
  useOidcStatus,
  useRecentErrors,
  useSchedulerJobs,
  useServerLocations,
  useStats,
} from "@/lib/queries"
import { useLiveEvents, useLiveFeedStatus } from "@/lib/live-feed-context"
import { linesText } from "@/components/error-logs/line-record"
import { cn } from "@/lib/utils"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { Card, CardContent } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { type LedTone, MonoChip, StateLine, StatusLed } from "@/components/settings/status-led"
import { StatusPhone, type StatusTile } from "@/components/settings/status-phone"
import { DesktopStatus, useLiveFeedSettled } from "@/components/settings/status-board-rows"
import { useIsMobile } from "@/hooks/use-mobile"
import {
  agentAdvisoryCards,
  agentsNeedingAttention,
  agentSummary,
  liveTone,
} from "@/components/settings/agents-logic"
import {
  formatIngestionCaptionText,
  resolveIngestionView,
} from "@/components/settings/status-ingestion"
import {
  errorSourceLabel,
  errorSourceSkippedText,
  errorSourceTone,
  accessLogFiles,
  advisoryCards,
  agentMoreProblemsText,
  authState,
  type CardState,
  compressionSummary,
  crowdsecState,
  databaseState,
  filterErrorRecords,
  formatApproxRows,
  formatSize,
  formatUptime,
  geoipState,
  lastEventState,
  liveFeedState,
  loginMethodBadges,
  oidcState,
  overallState,
  relativeTime,
  schedulerJobState,
  schedulerSummary,
  statusProblems,
  verdictTitle,
  type ServerLocationRow,
  serverLocationRows,
} from "@/components/settings/status-logic"

export function SectionIcon({ icon: Icon }: { icon: React.ComponentType<{ className?: string }> }) {
  return (
    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10">
      <Icon className="h-4 w-4 text-primary" />
    </div>
  )
}

const REJECTION_TEXT_CLASS = "pl-4 text-amber-700 dark:text-amber-400"
// Rows align to the top so a path that wraps keeps its LED and labels on its
// first line. These offsets center them on that line of the taller MonoChip.
const LED_BESIDE_CHIP = "mt-[7px]"
const TAG_BESIDE_CHIP = "mt-[3px] shrink-0 text-muted-foreground"

function phoneRowTone(available: boolean, hasRejection: boolean): LedTone {
  if (!available) return "red"
  return hasRejection ? "amber" : "emerald"
}

function Counter({ label, value }: { label: string; value: number | undefined }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-sm font-medium tabular-nums">
        {value === undefined ? "-" : value.toLocaleString()}
      </span>
    </div>
  )
}

/** Settings > Status: per-component health so a sidebar "Degraded" state is
 *  explainable in-app. Read-only; each card degrades independently. */
/** One server location line. Auto rows can be removed (a retired server's
 *  beacon otherwise stays on the map forever); override rows point at the env
 *  var that owns them. */
function ServerLocationLine({ row }: { row: ServerLocationRow }) {
  const [confirming, setConfirming] = useState(false)
  const remove = useDeleteServerLocation()
  // On a phone this line sits in a vaul drawer, whose bundled Radix copy
  // keeps focus out of a nested AlertDialog, so the confirmation is inline.
  const isMobile = useIsMobile()
  // The inline confirmation stays open on a failed removal, so it can say so,
  // and puts focus on Keep, since disabling Remove while it ran dropped it.
  // A 404 means the location is already gone, which is what was asked for.
  const keepRef = useRef<HTMLButtonElement>(null)
  const [removeError, setRemoveError] = useState<string | null>(null)
  const removeLocationInline = () => {
    setRemoveError(null)
    remove.mutate(row.server, {
      onSuccess: () => setConfirming(false),
      onError: (error) => {
        // The generated client throws the parsed error body.
        const status =
          typeof error === "object" && error !== null && "status_code" in error
            ? error.status_code
            : undefined
        if (status === 404) {
          setConfirming(false)
          return
        }
        setRemoveError(
          status === 409
            ? `${row.server}'s location is now pinned by MAP_SERVER_LOCATIONS. Edit it there.`
            : "The location could not be removed. Try again.",
        )
        requestAnimationFrame(() => keepRef.current?.focus())
      },
    })
  }
  // Focus goes back to the trash button when the inline confirmation closes;
  // otherwise the drawer's focus trap drops it at the top of the drawer.
  const trashRef = useRef<HTMLButtonElement>(null)
  const wasConfirming = useRef(false)
  useEffect(() => {
    if (wasConfirming.current && !confirming && isMobile) trashRef.current?.focus()
    wasConfirming.current = confirming
  }, [confirming, isMobile])
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <MonoChip>{row.server}</MonoChip>
      <span className="text-muted-foreground tabular-nums">{row.coords}</span>
      <span className={cn("tabular-nums", row.stale ? "text-amber-500" : "text-muted-foreground")}>
        {row.lastSeen}
      </span>
      {row.source === "override" ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Badge variant="outline" className="ml-auto">
              override
            </Badge>
          </TooltipTrigger>
          <TooltipContent>Pinned by MAP_SERVER_LOCATIONS; edit it there.</TooltipContent>
        </Tooltip>
      ) : (
        <>
          <span className="ml-auto text-muted-foreground">auto</span>
          <Button
            ref={trashRef}
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`Remove location for ${row.server}`}
            className="text-muted-foreground hover:text-destructive"
            // Reopening mid-request would reset the mutation and lose its outcome.
            disabled={remove.isPending}
            onClick={() => {
              setRemoveError(null)
              setConfirming(true)
            }}
          >
            <Trash2 />
          </Button>
        </>
      )}
      {/* Outside the auto/override branch: a 409 refetch turns the row into an
          override, and the explanation has to stay on screen. */}
      {isMobile && confirming && (
        <div
          role="group"
          aria-label={`Remove the location for ${row.server}?`}
          className="basis-full space-y-2 rounded-md border border-border/60 p-2"
        >
          <p className="text-muted-foreground">
            Remove the location for {row.server}? Its beacon leaves the map and live routes stop
            flying to it. If an agent still ingests as {row.server}, the location comes back at that
            agent's next refresh.
          </p>
          {removeError && (
            <p role="alert" className="text-destructive">
              {removeError}
            </p>
          )}
          <div className="flex gap-2">
            <Button
              ref={keepRef}
              type="button"
              size="sm"
              variant="outline"
              autoFocus
              // Closing mid-request would hide whether the removal worked.
              disabled={remove.isPending}
              onClick={() => setConfirming(false)}
            >
              Keep
            </Button>
            {row.source !== "override" && (
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={remove.isPending}
                onClick={removeLocationInline}
              >
                Remove
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

const BOARD_WAIT_MS = 3_000

/** Failed, or retrying after failing with nothing read yet. A retry with no
 *  data resets the query to pending, which would flip its row between
 *  Unavailable and Loading on every poll. */
function failedSoFar(query: { isError: boolean; data: unknown; errorUpdateCount: number }) {
  return query.isError || (query.data === undefined && query.errorUpdateCount > 0)
}

export function StatusOverview() {
  const {
    data: health,
    isError: healthQueryError,
    isLoading: healthLoading,
    errorUpdateCount: healthErrorCount,
  } = useHealth()
  // A retry with no data resets the query to pending, which would flip the
  // verdict from Unreachable to Loading and back on every poll.
  const healthError = healthQueryError || (health === undefined && healthErrorCount > 0)
  const { data: stats, isError: statsError } = useStats()
  const crowdsecQuery = useCrowdsecStatus()
  const { data: crowdsec, isError: crowdsecError, isLoading: crowdsecLoading } = crowdsecQuery
  const { data: me, isError: meError, isLoading: meLoading } = useMe()
  const { data: oidc, isError: oidcError, isLoading: oidcLoading } = useOidcStatus()
  const { data: crowdsecStats } = useCrowdsecStats()
  const { data: files, isError: filesError } = useLogFiles()
  const jobsQuery = useSchedulerJobs()
  const { data: schedulerData, isError: jobsError, isLoading: jobsLoading } = jobsQuery
  const jobs = schedulerData?.jobs
  const { data: dbInfo } = useDatabaseInfo()
  const logsQuery = useRecentErrors()
  const { data: logRecords, isError: logsError, isLoading: logsLoading } = logsQuery
  const { data: serverLocations } = useServerLocations()
  const instancesQuery = useInstances()
  const { data: instances, isLoading: instancesLoading } = instancesQuery
  const instancesError = failedSoFar(instancesQuery)
  // The desktop board decides which rows start open from its first look, so
  // it waits for the first answer of every query that can turn a row amber or
  // red, instead of opening Ingestion and closing it when a slower one does.
  const boardLoading =
    healthLoading ||
    crowdsecLoading ||
    meLoading ||
    oidcLoading ||
    jobsLoading ||
    logsLoading ||
    instancesLoading
  // Once shown, the board stays. A retry after a failed first read sets
  // isLoading again, and unmounting would drop focus and the open rows.
  const boardShown = useRef(false)
  // A query that hangs on its first answer must not hide the page, so the
  // board shows what has answered after a few seconds.
  const [waitedLong, setWaitedLong] = useState(false)
  useEffect(() => {
    const id = setTimeout(() => setWaitedLong(true), BOARD_WAIT_MS)
    return () => clearTimeout(id)
  }, [])
  if (!boardLoading || waitedLong) boardShown.current = true
  const feedStatus = useLiveFeedStatus()
  // Started here, not in the board, so the grace period runs while the
  // queries load.
  const liveFeedSettled = useLiveFeedSettled(feedStatus)
  const isMobile = useIsMobile()
  // Probe the live WebSocket while this page is open: the client is
  // per-tab and lazy, so without our own subscription the card could
  // never read anything but disconnected. Last unsubscriber closes it.
  useLiveEvents(() => {}, true)

  const now = Date.now()
  const access = accessLogFiles(files)
  const ingestion = resolveIngestionView({
    health,
    healthError,
    stats,
    statsError,
    accessFiles: access,
    filesLoaded: files !== undefined,
    filesError,
    instances,
    instancesLoading,
    instancesError,
  })
  const uptime = formatUptime(health?.startedAt, now)
  const geoipRefreshJob = jobs?.find((j) => j.id === "geoip-refresh")
  const recentErrors = filterErrorRecords(logRecords, 5)
  const locationRows = serverLocationRows(serverLocations, now)
  const oidcLine = oidcState(oidc, oidcError)
  // The summary uses the cached answer so the Agents card stays put through a
  // failed refetch; the advisory cards do not, since that answer may be stale.
  const agentOverview = agentSummary(instances)
  const agentCards = instancesError ? [] : agentAdvisoryCards(instances)
  const overall = overallState(
    health,
    healthError,
    instancesError ? 0 : agentsNeedingAttention(instances).length,
  )

  // Card bodies for the phone tiles' drawers.
  const authBody = (
    <>
      <StateLine state={authState(me, meError)} />
      {me?.mode === "session" && (
        <p className="text-xs text-muted-foreground">
          User <MonoChip>{me.username}</MonoChip>
        </p>
      )}
      {oidcLine && <StateLine state={oidcLine} />}
      {oidc?.configured && (
        <p className="text-xs text-muted-foreground">
          {oidc.providerName} <MonoChip>{oidc.issuer}</MonoChip>
        </p>
      )}
      {oidc?.configured && (
        <div className="flex items-center gap-2">
          {loginMethodBadges(oidc).map((label) => (
            <Badge key={label} variant="outline">
              {label}
            </Badge>
          ))}
        </div>
      )}
    </>
  )
  const phoneCaption =
    ingestion.caption && ingestion.caption.kind !== "local"
      ? formatIngestionCaptionText(ingestion.caption, now)
      : null
  const ingestionBody = (
    <>
      <StateLine state={ingestion.state} />
      {phoneCaption && <p className="text-xs text-muted-foreground">{phoneCaption}</p>}
      {ingestion.showCounters &&
        (ingestion.countersError ? (
          <p className="text-xs text-muted-foreground">Statistics unavailable.</p>
        ) : (
          <div className="grid grid-cols-2 gap-x-6 gap-y-1">
            <Counter label="Parsed lines" value={ingestion.counters.parsedLines} />
            <Counter label="Processed" value={ingestion.counters.processed} />
            <Counter label="Skipped lines" value={ingestion.counters.skipped} />
            <Counter label="Ignored lines" value={ingestion.counters.ignored} />
            <Counter label="Pending records" value={ingestion.counters.pending} />
            {ingestion.counters.failedBatches > 0 && (
              <Counter label="Failed batches" value={ingestion.counters.failedBatches} />
            )}
            {ingestion.counters.failedRecords > 0 && (
              <Counter label="Dropped records" value={ingestion.counters.failedRecords} />
            )}
          </div>
        ))}
      {ingestion.showCounters && (ingestion.mode !== "local" || health !== undefined) && (
        <div className="flex items-center gap-2 text-xs">
          <span className="text-muted-foreground">Last event</span>
          {(() => {
            const state = lastEventState(
              ingestion.counters.lastRecordAt,
              ingestion.counters.running,
              now,
            )
            return (
              <>
                <StatusLed tone={state.tone} />
                <span className="font-medium">{state.label}</span>
                {state.detail && <span className="text-muted-foreground">{state.detail}</span>}
              </>
            )
          })()}
        </div>
      )}
      {/* A disabled parser tails nothing by design, so the file list
          (which would only say "No access logs configured.") is noise. */}
      {ingestion.showAccessSources && (
        <div className="space-y-2 border-t pt-3">
          <p className="text-xs font-medium text-muted-foreground">Access log sources</p>
          {ingestion.accessFilesError && (
            <p className="text-xs text-muted-foreground">File list unavailable.</p>
          )}
          {!ingestion.accessFilesError &&
            !ingestion.countersError &&
            ingestion.accessSourcesKnown &&
            ingestion.accessFiles.length === 0 &&
            ingestion.lokiSources.length === 0 && (
              <p className="text-xs text-muted-foreground">{ingestion.emptyAccessText}</p>
            )}
          {ingestion.accessFiles.map((file) => {
            const tone = liveTone(
              phoneRowTone(file.available, Boolean(file.rejectionReason)),
              file.live,
            )
            const availableMeta = [
              file.sizeBytes !== null ? formatSize(file.sizeBytes) : null,
              file.modifiedAt ? new Date(file.modifiedAt).toLocaleString() : null,
            ]
              .filter(Boolean)
              .join(" · ")
            return (
              <div key={file.key} className="space-y-0.5 text-xs">
                <div className="flex items-start gap-2">
                  <StatusLed tone={tone} className={LED_BESIDE_CHIP} />
                  <MonoChip className="min-w-0 wrap-anywhere">{file.path}</MonoChip>
                  {file.instanceName && (
                    <span className={TAG_BESIDE_CHIP}>{file.instanceName}</span>
                  )}
                </div>
                {file.available ? (
                  availableMeta && (
                    <p className="pl-4 text-muted-foreground tabular-nums">{availableMeta}</p>
                  )
                ) : (
                  <p className={cn("pl-4", file.live ? "text-red-500" : "text-muted-foreground")}>
                    {file.unavailableLabel}
                  </p>
                )}
                {file.rejectionText && (
                  <p className={file.live ? REJECTION_TEXT_CLASS : "pl-4 text-muted-foreground"}>
                    {file.rejectionText}
                  </p>
                )}
              </div>
            )
          })}
          {ingestion.lokiSources.map((source) => {
            const tone = liveTone(
              phoneRowTone(source.available, Boolean(source.rejectionReason)),
              source.live,
            )
            return (
              <div key={source.key} className="space-y-0.5 text-xs">
                <div className="flex items-start gap-2">
                  <StatusLed tone={tone} className={LED_BESIDE_CHIP} />
                  <MonoChip className="min-w-0 wrap-anywhere">{source.query}</MonoChip>
                  {source.instanceName && (
                    <span className={TAG_BESIDE_CHIP}>{source.instanceName}</span>
                  )}
                </div>
                <p className="pl-4 text-muted-foreground tabular-nums wrap-anywhere">
                  {source.server && `${source.server} · `}
                  {source.logFormat ?? "format pending"} · {linesText(source.parsedLines)}
                  {!source.available && (
                    <>
                      {" · "}
                      <span className={source.live ? "text-red-500" : undefined}>
                        {source.unavailableReason === "rejected" ? "rejected" : "unreachable"}
                      </span>
                    </>
                  )}
                </p>
                {source.rejectionText && (
                  <p className={source.live ? REJECTION_TEXT_CLASS : "pl-4 text-muted-foreground"}>
                    {source.rejectionText}
                  </p>
                )}
              </div>
            )
          })}
        </div>
      )}
      {/* Error sources are read whether access tailing is on or not. */}
      {ingestion.errorSources.length > 0 && (
        <div className="space-y-2 border-t pt-3">
          <p className="text-xs font-medium text-muted-foreground">Error log sources</p>
          {ingestion.errorSources.map((source) => {
            const skippedText = errorSourceSkippedText(source.skippedLines)
            return (
              <div key={source.key} className="space-y-0.5 text-xs">
                <div className="flex items-start gap-2">
                  <StatusLed
                    tone={liveTone(errorSourceTone(source, "drawer"), source.live)}
                    className={LED_BESIDE_CHIP}
                  />
                  <MonoChip className="min-w-0 wrap-anywhere">{source.path}</MonoChip>
                  {source.instanceName && (
                    <span className={TAG_BESIDE_CHIP}>{source.instanceName}</span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-4">
                  {source.kind === "loki" && (
                    <Badge variant="outline" className="shrink-0">
                      Loki
                    </Badge>
                  )}
                  {source.available ? (
                    <span className="text-muted-foreground tabular-nums">
                      {[
                        source.sizeBytes !== null ? formatSize(source.sizeBytes) : null,
                        linesText(source.linesRead),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  ) : (
                    <span className={source.live ? "text-red-500" : "text-muted-foreground"}>
                      {errorSourceLabel(source)}
                    </span>
                  )}
                </div>
                {skippedText && (
                  <p className="pl-4 text-muted-foreground tabular-nums">{skippedText}</p>
                )}
              </div>
            )
          })}
          {ingestion.errorTotals.length > 0 && (
            <p className="text-xs text-muted-foreground tabular-nums">
              {ingestion.errorTotals.map((part, index) => (
                <Fragment key={part.kind}>
                  {index > 0 && " · "}
                  <span
                    className={
                      part.kind === "dropped" ? "text-amber-700 dark:text-amber-400" : undefined
                    }
                  >
                    {part.text}
                  </span>
                </Fragment>
              ))}
            </p>
          )}
        </div>
      )}
    </>
  )
  const databaseBody = (
    <>
      <StateLine state={databaseState(health)} />
      {dbInfo?.reachable && (
        <>
          <div className="space-y-1 text-xs text-muted-foreground">
            <p>
              {dbInfo.sizeBytes !== null && (
                <span className="font-medium text-foreground">{formatSize(dbInfo.sizeBytes)}</span>
              )}{" "}
              total · PostgreSQL {dbInfo.postgresVersion?.split(" ")[0]} · TimescaleDB{" "}
              {dbInfo.timescaledbVersion}
            </p>
            <p>
              Raw events kept {dbInfo.retentionDays} days, debug lines {dbInfo.debugRetentionDays}{" "}
              days
            </p>
            {compressionSummary(dbInfo.hypertables) && (
              <p>Compression {compressionSummary(dbInfo.hypertables)}</p>
            )}
          </div>
          <div className="space-y-2 border-t pt-3">
            <p className="text-xs font-medium text-muted-foreground">Hypertables</p>
            {dbInfo.hypertables.map((t) => (
              <div key={t.name} className="flex items-center gap-2 text-xs">
                <MonoChip>{t.name}</MonoChip>
                <span className="ml-auto text-muted-foreground tabular-nums">
                  ~{formatApproxRows(t.approxRows)} rows
                  {t.totalBytes !== null && ` · ${formatSize(t.totalBytes)}`}
                </span>
              </div>
            ))}
          </div>
        </>
      )}
    </>
  )
  const geoipBody = (
    <>
      <StateLine state={geoipState(health)} />
      <div className="space-y-1 text-xs text-muted-foreground">
        {health?.geoip.dbBuildDate && (
          <p>City database built {relativeTime(health.geoip.dbBuildDate, now)}</p>
        )}
        {health && !health.geoip.asnAvailable && <p>ASN not loaded</p>}
        {health?.geoip.asnAvailable && health.geoip.asnDbBuildDate && (
          <p>ASN database built {relativeTime(health.geoip.asnDbBuildDate, now)}</p>
        )}
        {geoipRefreshJob?.nextRunTime && (
          <p>Next refresh {relativeTime(geoipRefreshJob.nextRunTime, now)}</p>
        )}
      </div>
    </>
  )
  const crowdsecBody = (
    <>
      <StateLine state={crowdsecState(crowdsec, crowdsecError)} />
      {crowdsec?.enabled && !crowdsec.liveUpdates && (
        <p className="text-xs text-muted-foreground">Live updates paused</p>
      )}
      <div className="flex items-center gap-2">
        {crowdsec?.enabled && (
          <Badge variant="outline">{crowdsec.writeEnabled ? "write enabled" : "read only"}</Badge>
        )}
        {crowdsecStats && (
          <Link
            to="/security"
            className="tap-area text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
          >
            {crowdsecStats.total.toLocaleString()} active decisions
          </Link>
        )}
      </div>
    </>
  )
  const schedulerBody = (
    <>
      {jobsError && <p className="text-xs text-muted-foreground">Job list unavailable.</p>}
      {jobs?.map((job) => {
        const state = schedulerJobState(job)
        return (
          <div key={job.id} className="flex items-center gap-2 text-xs">
            <StatusLed tone={state.tone} pulse={job.running} />
            <span className="font-medium">{job.name}</span>
            <span className="ml-auto text-muted-foreground">
              {job.running
                ? "running"
                : job.nextRunTime
                  ? `next ${relativeTime(job.nextRunTime, now)}`
                  : state.label}
            </span>
          </div>
        )
      })}
    </>
  )
  const liveFeedBody = (
    <>
      <StateLine state={liveFeedState(feedStatus)} />
    </>
  )
  const agentsBody = agentOverview && (
    <>
      {instancesError ? (
        <div className="flex items-center gap-2">
          <StatusLed tone="muted" />
          <span className="text-sm font-medium">Agent list unavailable</span>
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <StatusLed tone={agentOverview.tone} pulse={agentOverview.tone === "emerald"} />
          <Link
            to="/settings/agents"
            className="tap-area text-sm font-medium underline underline-offset-2"
          >
            {agentOverview.line}
          </Link>
        </div>
      )}
    </>
  )
  const locationsBody = (
    <>
      {locationRows.map((row) => (
        <ServerLocationLine key={row.server} row={row} />
      ))}
    </>
  )
  const recentErrorsBody = (
    <>
      {logsError && <p className="text-xs text-muted-foreground">Log tail unavailable.</p>}
      {!logsError && recentErrors.length === 0 && (
        <p className="text-xs text-muted-foreground">No recent errors.</p>
      )}
      {recentErrors.map((r, i) => (
        <div key={i} className="flex items-baseline gap-2 text-xs">
          <span className="shrink-0 text-muted-foreground tabular-nums">
            {r.timestamp ? new Date(r.timestamp).toLocaleString() : ""}
          </span>
          {r.logger && <MonoChip>{r.logger}</MonoChip>}
          <span className="truncate">{r.event}</span>
        </div>
      ))}
    </>
  )

  if (!boardShown.current && !isMobile) return <Skeleton className="h-[476px] w-full rounded-xl" />
  if (healthLoading && isMobile) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-20 w-full" />
        <div className="grid gap-4 md:grid-cols-2">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <Skeleton key={i} className="h-40 w-full" />
          ))}
        </div>
      </div>
    )
  }

  if (isMobile) {
    const problems = statusProblems(advisoryCards(health), agentCards)
    const errorsState: CardState = logsError
      ? { tone: "muted", label: "Unavailable" }
      : recentErrors.length > 0
        ? { tone: "amber", label: `${recentErrors.length} recent` }
        : { tone: "emerald", label: "None" }
    const tiles: StatusTile[] = [
      {
        id: "auth",
        icon: ShieldUser,
        title: "Authentication",
        state: authState(me, meError),
        sub: me?.mode === "session" ? `User ${me.username}` : undefined,
        body: authBody,
      },
      {
        id: "ingestion",
        icon: Activity,
        title: "Ingestion",
        description: "Access log tailing and parsing pipeline",
        state: ingestion.state,
        sub: ingestion.tileSub,
        body: ingestionBody,
        link: ingestion.agentsLink,
      },
      {
        id: "database",
        icon: Database,
        title: "Database",
        description: "TimescaleDB connection",
        state: databaseState(health),
        sub: dbInfo?.sizeBytes != null ? formatSize(dbInfo.sizeBytes) : undefined,
        body: databaseBody,
      },
      {
        id: "geoip",
        icon: Globe,
        title: "GeoIP",
        description: health
          ? geoipLabel(health.geoip.provider, health.geoip.source)
          : "GeoIP databases",
        state: geoipState(health),
        sub: health?.geoip.dbBuildDate
          ? `City built ${relativeTime(health.geoip.dbBuildDate, now)}`
          : undefined,
        body: geoipBody,
      },
      {
        id: "crowdsec",
        icon: ShieldCheck,
        title: "CrowdSec",
        description: "LAPI integration for viewing and managing bans",
        state: crowdsecState(crowdsec, crowdsecError),
        sub: crowdsecStats ? `${crowdsecStats.total.toLocaleString()} decisions` : undefined,
        body: crowdsecBody,
      },
      (() => {
        const state = schedulerSummary(jobs, jobsError, now)
        return {
          id: "scheduler",
          icon: CalendarClock,
          title: "Scheduler",
          description: "Background jobs",
          state: { tone: state.tone, label: state.label },
          sub: state.detail,
          body: schedulerBody,
          link: { to: "/settings/scheduler", label: "Open Scheduler" },
        }
      })(),
      {
        id: "live-feed",
        icon: Radio,
        title: "Live feed",
        description: "WebSocket stream for the map and live views, probed while this page is open",
        state: liveFeedState(feedStatus),
        body: liveFeedBody,
      },
      ...(agentOverview
        ? [
            {
              id: "agents",
              icon: Network,
              title: "Agents",
              description: "Other instances writing to this database",
              state: instancesError
                ? ({ tone: "muted", label: "Unavailable" } as const)
                : { tone: agentOverview.tone, label: agentOverview.line },
              body: agentsBody,
            },
          ]
        : []),
      ...(locationRows.length > 0
        ? [
            {
              id: "locations",
              icon: MapPin,
              title: "Server locations",
              description: "Where each server sits on the map and where its live routes land",
              state: {
                tone: "emerald",
                label: locationRows.length === 1 ? "1 server" : `${locationRows.length} servers`,
              } as const,
              body: locationsBody,
            },
          ]
        : []),
      {
        id: "recent-errors",
        icon: TriangleAlert,
        title: "Recent errors",
        description: "Latest error-level events from the application log",
        state: errorsState,
        body: recentErrorsBody,
        link: { to: "/settings/logs", label: "Open Logs" },
      },
    ]
    return (
      <StatusPhone
        verdict={{
          tone: overall.tone,
          title: verdictTitle(overall, problems.length),
          detail: overall.detail,
          meta: health
            ? [uptime, `Updated ${new Date(health.timestamp).toLocaleTimeString()}`]
                .filter(Boolean)
                .join(" · ")
            : undefined,
        }}
        problems={problems}
        tiles={tiles}
      />
    )
  }

  return (
    <div className="space-y-4">
      {advisoryCards(health).map((card) => (
        <Card
          key={card.id}
          className={cn(
            "border-l-2",
            card.tone === "red" ? "border-l-red-500" : "border-l-amber-500",
          )}
        >
          <CardContent className="space-y-1 pt-4">
            <div className="flex items-center gap-2 text-sm font-medium">
              <StatusLed tone={card.tone} />
              {card.label}
            </div>
            {card.detail && <p className="text-xs text-muted-foreground">{card.detail}</p>}
            {card.remedy && (
              <code className="block w-fit whitespace-pre-line rounded bg-muted px-2 py-1 text-xs">
                {card.remedy}
              </code>
            )}
            {card.docsUrl && (
              <a
                href={card.docsUrl}
                target="_blank"
                rel="noreferrer"
                className="tap-area text-xs text-primary underline underline-offset-2"
              >
                Setup guide
              </a>
            )}
          </CardContent>
        </Card>
      ))}

      {agentCards.map((card) => {
        const moreProblems = agentMoreProblemsText(card.moreCount)
        return (
          <Card
            key={`agent-${card.instanceName}`}
            className={cn(
              "border-l-2",
              card.tone === "red" ? "border-l-red-500" : "border-l-amber-500",
            )}
          >
            <CardContent className="space-y-1 pt-4">
              <div className="flex items-center gap-2 text-sm font-medium">
                <StatusLed tone={card.tone} />
                {card.summary}
              </div>
              <p className="text-xs text-muted-foreground">
                {moreProblems && `${moreProblems} `}
                <Link
                  to="/settings/agents"
                  search={{ instance: card.instanceName }}
                  className="tap-area text-primary underline underline-offset-2"
                >
                  Open {card.instanceName} on the Agents page
                </Link>
              </p>
            </CardContent>
          </Card>
        )
      })}

      <DesktopStatus
        data={{
          health,
          healthError,
          ingestion,
          crowdsec,
          crowdsecError: failedSoFar(crowdsecQuery),
          crowdsecStats,
          me,
          meError,
          oidc,
          oidcError,
          jobs,
          jobsError: failedSoFar(jobsQuery),
          dbInfo,
          recentErrors,
          logsLoaded: logRecords !== undefined,
          logsError: failedSoFar(logsQuery),
          locationRows,
          agentOverview,
          instancesError,
          feedStatus,
          liveFeedSettled,
          overall,
        }}
      />
    </div>
  )
}
