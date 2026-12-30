import { geoipLabel } from "@/lib/geoip"
import { useEffect, useState, type ReactNode } from "react"
import { Link } from "@tanstack/react-router"
import {
  Bug,
  ChevronDown,
  Copy,
  Copyright,
  Cpu,
  Database,
  ExternalLink,
  FileClock,
  Globe2,
  OctagonX,
  ShieldAlert,
} from "lucide-react"
import { toast } from "sonner"
import type {
  AboutResponse,
  AbuseIpdbBlacklistAboutView,
  DropListsAboutView,
} from "@/generated/api/types.gen"
import { formatNumber } from "@/lib/api"
import { copyText } from "@/lib/clipboard"
import { formatTs } from "@/lib/datetime"
import { dropFeedRecords, dropListsErrorLines } from "@/lib/drop-lists"
import { useAbout, useReleaseCheck } from "@/lib/queries"
import { releaseCheckLine, skippedReleasesText } from "@/lib/release-check"
import { saveSeenRelease } from "@/lib/release-seen"
import { displayVersion, hasUncommittedChanges, publicVersion } from "@/lib/version"
import { cn } from "@/lib/utils"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Skeleton } from "@/components/ui/skeleton"
import { MonoChip, StatusLed } from "@/components/settings/status-led"
import { BrandMark } from "@/components/brand/brand-mark"
import { Wordmark } from "@/components/brand/wordmark"
import { AsnListDialog } from "@/components/settings/asn-list-dialog"
import {
  aboutDetailsText,
  abuseipdbBlacklistStatus,
  abuseipdbBlacklistSummary,
  buildDateLabel,
  databaseSummary,
  dropListsStatus,
  dropListsSummary,
  geoipFreshness,
  geoipSummary,
  migrationStatus,
  runtimeLabel,
  runtimeSummary,
  shortPostgresVersion,
  splitPath,
  startsOpen,
  type SectionSummary,
} from "@/components/settings/about-logic"
import { useIsMobile } from "@/hooks/use-mobile"

function formatUptime(startedAt: string | null | undefined): string {
  if (!startedAt) return "unknown"
  let seconds = Math.max(0, Math.floor((Date.now() - new Date(startedAt).getTime()) / 1000))
  const days = Math.floor(seconds / 86_400)
  seconds %= 86_400
  const hours = Math.floor(seconds / 3_600)
  seconds %= 3_600
  const minutes = Math.floor(seconds / 60)
  if (days > 0) return `${days}d ${hours}h ${minutes}m`
  if (hours > 0) return `${hours}h ${minutes}m`
  return `${minutes}m`
}

/** Which alembic revision the database is on, against the one this build ships. */
function MigrationState({ database }: { database: AboutResponse["database"] }) {
  const { migrationRevision, migrationName, migrationHead } = database
  if (!migrationRevision) return <span className="text-muted-foreground">unavailable</span>
  const atHead = migrationRevision === migrationHead
  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
      {migrationName && <span className="text-muted-foreground">{migrationName}</span>}
      <MonoChip>{migrationRevision}</MonoChip>
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <StatusLed tone={atHead ? "emerald" : "amber"} />
        {atHead ? "at head" : `build ships ${migrationHead}`}
      </span>
    </span>
  )
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-border/40 py-1.5 last:border-0">
      <span className="text-sm text-muted-foreground">{label}</span>
      <span className="break-all text-right text-sm">{value ?? "unknown"}</span>
    </div>
  )
}

function SectionIcon({ icon: Icon }: { icon: React.ComponentType<{ className?: string }> }) {
  return (
    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10">
      <Icon className="h-4 w-4 text-primary" />
    </div>
  )
}

const RELEASE_LINE_TICK_MS = 60_000

/** Marks the release seen only once its announcement is on screen. */
function useReleaseLine() {
  const { data: releaseCheck } = useReleaseCheck()
  const [nowMs, setNowMs] = useState(() => Date.now())
  const releaseLine = releaseCheckLine(releaseCheck, nowMs)
  const announcedVersion =
    releaseLine?.kind === "available" ? releaseCheck?.latest?.version : undefined

  useEffect(() => {
    if (announcedVersion) saveSeenRelease(announcedVersion)
  }, [announcedVersion])

  const lineShown = releaseLine !== null
  useEffect(() => {
    if (!lineShown) return
    const interval = setInterval(() => setNowMs(Date.now()), RELEASE_LINE_TICK_MS)
    return () => clearInterval(interval)
  }, [lineShown])

  return { releaseLine, latest: releaseCheck?.latest ?? null }
}

const TRACK_STEP =
  "relative flex gap-3.5 pb-5 last:pb-0 @2xl:min-w-0 @2xl:flex-1 @2xl:pb-0 @2xl:pr-10 @2xl:group-data-[steps]/track:flex-col @2xl:group-data-[steps]/track:gap-2.5"

/** Dashed line from a step's node to the next step's. */
function TrackConnector() {
  return (
    <span
      aria-hidden
      className="absolute top-4 bottom-1 left-[5px] border-l border-dashed border-muted-foreground/40 @2xl:top-[10px] @2xl:right-2 @2xl:bottom-auto @2xl:left-5 @2xl:border-t @2xl:border-l-0"
    />
  )
}

/** One stop on the version track: the running build or the newer release. */
function TrackStop({
  stop,
  label,
  version,
  versionTitle,
  children,
  connector = false,
}: {
  stop: "running" | "available"
  label: string
  version: string
  versionTitle?: string
  children?: ReactNode
  connector?: boolean
}) {
  return (
    <li className={cn(TRACK_STEP, "@2xl:max-w-64")}>
      {connector && <TrackConnector />}
      <span
        aria-hidden
        className={cn(
          "relative mt-[5px] size-[11px] shrink-0 rounded-full",
          stop === "running"
            ? "bg-foreground"
            : "border-[1.5px] border-primary bg-card shadow-[0_0_8px_color-mix(in_oklab,var(--primary)_40%,transparent)]",
        )}
      />
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p
          title={versionTitle}
          className={cn(
            "mt-0.5 font-mono leading-tight tracking-tight break-all",
            stop === "running"
              ? "text-[22px] font-semibold"
              : "text-[17px] font-medium text-muted-foreground",
          )}
        >
          {version}
        </p>
        {children}
      </div>
    </li>
  )
}

/** The releases between the running build and the newest, as one small step. */
function SkippedReleases({ text, href }: { text: string; href: string }) {
  // Keeps the link icon on the same line as the last word when the text wraps.
  const lastSpace = text.lastIndexOf(" ")
  return (
    <li className={cn(TRACK_STEP, "@2xl:max-w-64")}>
      <TrackConnector />
      <span
        aria-hidden
        className="relative mt-[5px] flex size-[11px] shrink-0 items-center justify-center"
      >
        <span className="size-[5px] rounded-full bg-muted-foreground/70" />
      </span>
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        className={cn(
          "self-start pt-[3px] text-xs text-muted-foreground hover:text-foreground @2xl:pt-0",
          "tap-area",
        )}
      >
        {text.slice(0, lastSpace + 1)}
        <span className="whitespace-nowrap">
          {text.slice(lastSpace + 1)}
          <ExternalLink className="ml-1.5 inline h-3 w-3 align-[-1px]" />
        </span>
      </a>
    </li>
  )
}

/** The running version, its uptime, and the newer release when there is one. */
function InstallationCard({
  app,
  repository,
  actions,
}: {
  app: AboutResponse["app"]
  repository: string
  actions?: ReactNode
}) {
  const { releaseLine, latest } = useReleaseLine()
  // The +local suffix repeats the commit linked below, so the headline drops
  // it and keeps the full string on hover.
  const fullVersion = displayVersion(app.version)
  const version = displayVersion(publicVersion(app.version))
  const newer = releaseLine?.kind === "available" && latest ? { ...releaseLine, latest } : null
  const skippedText = newer
    ? skippedReleasesText(newer.latest.newerReleaseCount, newer.latest.newerReleaseCountExact)
    : null

  return (
    <Card className="@container py-4 md:col-span-2 md:py-6">
      <CardContent className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 md:px-6">
        <div className="order-1 flex grow items-center gap-2.5">
          <BrandMark size={28} className="text-foreground @2xl:size-8" decorative />
          <Wordmark className="text-[14px] text-foreground @2xl:text-[16px]" />
        </div>
        <div className="order-2 flex items-center gap-2 text-sm @2xl:order-3">
          <StatusLed tone="emerald" pulse />
          <span className="text-muted-foreground">up</span>
          <span className="font-medium tabular-nums">{formatUptime(app.startedAt)}</span>
        </div>
        <ol
          className="group/track order-3 mt-3 flex basis-full flex-col @2xl:order-4 @2xl:flex-row"
          data-steps={newer ? "" : undefined}
        >
          <TrackStop
            stop="running"
            label="Running"
            version={version}
            versionTitle={fullVersion !== version ? fullVersion : undefined}
            connector={newer !== null}
          >
            {app.commit && (
              <a
                href={`${repository}/commit/${app.commit}`}
                target="_blank"
                rel="noreferrer"
                title={app.commit}
                className={cn(
                  "mt-1 inline-flex items-baseline gap-1.5 text-[12.5px] text-muted-foreground hover:text-foreground",
                  "tap-area",
                )}
              >
                commit <span className="font-mono text-xs">{app.commit.slice(0, 7)}</span>
                <ExternalLink className="h-3 w-3 self-center" />
              </a>
            )}
            {hasUncommittedChanges(app.version) && (
              <p className="mt-1 text-xs text-muted-foreground">Built with uncommitted changes</p>
            )}
            {releaseLine?.kind === "up-to-date" && (
              <p className="mt-2 text-xs text-muted-foreground">{releaseLine.text}</p>
            )}
          </TrackStop>
          {skippedText && <SkippedReleases text={skippedText} href={`${repository}/releases`} />}
          {newer && (
            <TrackStop stop="available" label="Available" version={newer.latest.displayVersion}>
              <a
                href={newer.url}
                target="_blank"
                rel="noreferrer"
                className={cn(
                  "mt-1 inline-flex items-center gap-1.5 text-[12.5px] underline decoration-muted-foreground/50 underline-offset-[3px] hover:decoration-foreground",
                  "tap-area",
                )}
              >
                Release notes
                <ExternalLink className="h-3 w-3" />
              </a>
              {newer.checked && (
                <p className="mt-2 text-xs text-muted-foreground">{newer.checked}</p>
              )}
            </TrackStop>
          )}
        </ol>
        <div className="order-4 mt-3 flex basis-full flex-wrap gap-1.5 border-t border-border/60 pt-4 @2xl:order-2 @2xl:mt-0 @2xl:mr-2 @2xl:basis-auto @2xl:border-0 @2xl:pt-0">
          <Badge variant="outline" className="text-muted-foreground">
            {app.environment}
          </Badge>
          <Badge variant="outline" className="text-muted-foreground">
            {runtimeLabel(app, version)}
          </Badge>
        </div>
        {actions && <div className="order-5 mt-1.5 flex basis-full flex-wrap gap-2">{actions}</div>}
      </CardContent>
    </Card>
  )
}

function DropListsState({ dropLists }: { dropLists: DropListsAboutView }) {
  const status = dropListsStatus(dropLists)
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <StatusLed tone={status.tone} />
      {status.label}
    </span>
  )
}

function DropTermsLink({ dropLists }: { dropLists: DropListsAboutView }) {
  return (
    <a
      href={dropLists.termsUrl}
      target="_blank"
      rel="noopener noreferrer"
      className="tap-area whitespace-nowrap underline underline-offset-2"
    >
      Terms of use
      <ExternalLink className="ml-1 inline size-3 align-[-1px]" />
    </a>
  )
}

const DROP_LISTS_EXPLAINER =
  "Networks hijacked or run by spam and cybercrime operations. Their IPs get a dashed red outline, and listed ASNs a DROP badge."

const DROP_LISTS_PENDING =
  "The scheduler downloads the lists every DROP_REFRESH_HOURS, 24 hours by default."

function DropListsCredit({ dropLists }: { dropLists: DropListsAboutView }) {
  return (
    <>
      {dropLists.copyright && <>{dropLists.copyright} · </>}
      <DropTermsLink dropLists={dropLists} />
    </>
  )
}

/** The DROP lists card: each feed's last error, record counts, and the list's credit. */
function DropListsCard({ dropLists, wide }: { dropLists: DropListsAboutView; wide: boolean }) {
  return (
    <Card className={cn(wide && "md:col-span-2")}>
      <CardHeader>
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <SectionIcon icon={OctagonX} />
            <CardTitle>DROP lists</CardTitle>
          </div>
          <DropListsState dropLists={dropLists} />
        </div>
      </CardHeader>
      <CardContent>
        {dropListsErrorLines(dropLists.feeds).map((errorLine) => (
          <p key={errorLine} className="pb-1.5 text-xs break-words text-muted-foreground">
            {errorLine}
          </p>
        ))}
        {dropLists.loaded ? (
          <>
            {dropFeedRecords(dropLists.feeds).map((feedRecords) => (
              <Row key={feedRecords.label} label={feedRecords.label} value={feedRecords.count} />
            ))}
            <p className="max-w-[80ch] pt-2 text-xs text-muted-foreground">
              {DROP_LISTS_EXPLAINER}
            </p>
            <p className="pt-1 text-xs text-muted-foreground">
              <DropListsCredit dropLists={dropLists} />
            </p>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">{DROP_LISTS_PENDING}</p>
        )}
      </CardContent>
    </Card>
  )
}

function PhoneDropListsValues({ dropLists }: { dropLists: DropListsAboutView }) {
  return (
    <>
      {dropListsErrorLines(dropLists.feeds).map((errorLine) => (
        <p key={errorLine} className="py-1 text-xs break-words text-muted-foreground">
          {errorLine}
        </p>
      ))}
      {dropLists.loaded ? (
        <>
          {dropFeedRecords(dropLists.feeds).map((feedRecords) => (
            <PhoneRow key={feedRecords.label} label={feedRecords.label} value={feedRecords.count} />
          ))}
          <p className="pt-1.5 text-xs text-muted-foreground">{DROP_LISTS_EXPLAINER}</p>
          <p className="pt-1 text-xs text-muted-foreground">
            <DropListsCredit dropLists={dropLists} />
          </p>
        </>
      ) : (
        <p className="pt-1 text-xs text-muted-foreground">{DROP_LISTS_PENDING}</p>
      )}
    </>
  )
}

const BLACKLIST_EXPLAINER =
  "IPs with a 100% abuse confidence score. They get a dashed red outline and an AbuseIPDB blacklist badge."

function blacklistPendingText(blacklist: AbuseIpdbBlacklistAboutView): string {
  return blacklist.source === "file"
    ? "GeoMetrikks reads ABUSEIPDB_BLACKLIST_FILE every 5 minutes."
    : "The scheduler downloads the list a minute after startup, then every ABUSEIPDB_BLACKLIST_REFRESH_HOURS, 24 hours by default."
}

function blacklistRecords(
  blacklist: AbuseIpdbBlacklistAboutView,
): { label: string; value: ReactNode }[] {
  return [
    { label: "Listed IPs", value: formatNumber(blacklist.ipCount) },
    {
      label: "Generated",
      value: blacklist.generatedAt ? formatTs(blacklist.generatedAt, "hourly") : "unknown",
    },
  ]
}

const BLACKLIST_SOURCE_LABEL = "Configured source"

/** Why the light is amber or red: a failed download, or a list too old to mark IPs with. */
function BlacklistNotes({
  blacklist,
  className,
}: {
  blacklist: AbuseIpdbBlacklistAboutView
  className: string
}) {
  return (
    <>
      {blacklist.lastAttemptFailed && blacklist.lastAttemptAt && (
        <p className={className}>
          The download at {formatTs(blacklist.lastAttemptAt, "hourly")} failed. The System log line{" "}
          <MonoChip className="break-words">abuseipdb_blacklist_refresh_failed</MonoChip> gives the
          reason. Older lines are in the log files on the Downloads tab of{" "}
          <Link to="/settings/logs" className="tap-area underline underline-offset-2">
            Logs
          </Link>
          .
        </p>
      )}
      {blacklist.expired && (
        <p className={className}>
          The list is more than 72 hours old, so GeoMetrikks stops marking its IPs until a newer one
          arrives.
        </p>
      )}
    </>
  )
}

function AbuseIpdbBlacklistCard({
  blacklist,
  wide,
}: {
  blacklist: AbuseIpdbBlacklistAboutView
  wide: boolean
}) {
  const status = abuseipdbBlacklistStatus(blacklist)
  return (
    <Card className={cn(wide && "md:col-span-2")}>
      <CardHeader>
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <SectionIcon icon={ShieldAlert} />
            <CardTitle>AbuseIPDB blacklist</CardTitle>
          </div>
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <StatusLed tone={status.tone} />
            {status.label}
          </span>
        </div>
      </CardHeader>
      <CardContent>
        <BlacklistNotes blacklist={blacklist} className="pb-1.5 text-xs text-muted-foreground" />
        {blacklist.refreshedAt ? (
          <>
            {blacklistRecords(blacklist).map((record) => (
              <Row key={record.label} label={record.label} value={record.value} />
            ))}
            <Row
              label={BLACKLIST_SOURCE_LABEL}
              value={blacklist.filePath ? <MonoChip>{blacklist.filePath}</MonoChip> : "API"}
            />
            {!blacklist.expired && (
              <p className="max-w-[80ch] pt-2 text-xs text-muted-foreground">
                {BLACKLIST_EXPLAINER}
              </p>
            )}
          </>
        ) : (
          <p className="text-sm text-muted-foreground">{blacklistPendingText(blacklist)}</p>
        )}
      </CardContent>
    </Card>
  )
}

function PhoneAbuseIpdbBlacklistValues({ blacklist }: { blacklist: AbuseIpdbBlacklistAboutView }) {
  const sourcePath = blacklist.filePath ? splitPath(blacklist.filePath) : null
  return (
    <>
      <BlacklistNotes blacklist={blacklist} className="py-1 text-xs text-muted-foreground" />
      {blacklist.refreshedAt ? (
        <>
          {blacklistRecords(blacklist).map((record) => (
            <PhoneRow key={record.label} label={record.label} value={record.value} />
          ))}
          <PhoneRow
            label={BLACKLIST_SOURCE_LABEL}
            value={sourcePath ? <MonoChip>{sourcePath.fileName}</MonoChip> : "API"}
          />
          {sourcePath?.folder && <PhoneRowDetail>in {sourcePath.folder}</PhoneRowDetail>}
          {!blacklist.expired && (
            <p className="pt-1.5 text-xs text-muted-foreground">{BLACKLIST_EXPLAINER}</p>
          )}
        </>
      ) : (
        <p className="pt-1 text-xs text-muted-foreground">{blacklistPendingText(blacklist)}</p>
      )}
    </>
  )
}

function DataAttributionCard() {
  return (
    <Card className="gap-4 py-4 md:col-span-2 md:gap-6 md:py-6">
      <CardHeader className="px-4 md:px-6">
        <div className="flex items-center gap-3">
          <SectionIcon icon={Copyright} />
          <CardTitle>
            <h2>Data attribution</h2>
          </CardTitle>
        </div>
      </CardHeader>
      <CardContent className="grid gap-x-8 gap-y-4 px-4 md:grid-cols-2 md:px-6">
        <div>
          <h3 className="mb-1.5 text-sm font-medium">IP2Location</h3>
          <p className="text-xs leading-relaxed text-muted-foreground">
            City and ASN data from{" "}
            <a
              className="tap-area underline underline-offset-2"
              target="_blank"
              rel="noopener noreferrer"
              href="https://www.ip2location.com"
            >
              IP2Location LITE
            </a>
            .
          </p>
          <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
            Copyright (c) 2001-2026 Hexasoft Development Sdn. Bhd. ·{" "}
            <a
              className="tap-area underline underline-offset-2"
              target="_blank"
              rel="noopener noreferrer"
              href="https://creativecommons.org/licenses/by-sa/4.0/"
            >
              CC BY-SA 4.0
            </a>
          </p>
        </div>
        <div>
          <h3 className="mb-1.5 text-sm font-medium">MaxMind</h3>
          <p className="text-xs leading-relaxed text-muted-foreground">
            City and ASN data from{" "}
            <a
              href="https://www.maxmind.com"
              target="_blank"
              rel="noopener noreferrer"
              className="tap-area underline underline-offset-2"
            >
              MaxMind GeoLite2
            </a>
            .
          </p>
          <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
            Database and Contents Copyright (c) 2026 MaxMind, Inc. ·{" "}
            <a
              className="tap-area underline underline-offset-2"
              target="_blank"
              rel="noopener noreferrer"
              href="https://www.maxmind.com/en/geolite/eula"
            >
              GeoLite EULA
            </a>
          </p>
        </div>
      </CardContent>
    </Card>
  )
}

/** Copy details, the issue tracker and the changelog, in the version card on phones. */
function VersionCardActions({ about }: { about: AboutResponse }) {
  const copyDetails = async () => {
    const detailsText = aboutDetailsText(about)
    if (await copyText(detailsText)) {
      toast.success(`Copied ${detailsText.split("\n").length} lines for a bug report`)
    } else {
      toast.error("The browser blocked the copy.")
    }
  }
  const actionClass = "px-3 text-[13px] [&_svg]:size-3.5"
  return (
    <>
      <Button variant="outline" className={actionClass} onClick={() => void copyDetails()}>
        <Copy />
        Copy details
      </Button>
      <Button variant="outline" className={actionClass} asChild>
        <a href={about.links.issues} target="_blank" rel="noopener noreferrer">
          <Bug />
          Report an issue
        </a>
      </Button>
      <Button variant="outline" className={actionClass} asChild>
        <Link to="/settings/changelog">
          <FileClock />
          Changelog
        </Link>
      </Button>
    </>
  )
}

/** A label and its value on one line, without breaking words to fit. */
function PhoneRow({ label, value }: { label: ReactNode; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-border/40 py-1.5 last:border-0">
      <span className="shrink-0 text-sm text-muted-foreground">{label}</span>
      <span className="min-w-0 text-right text-sm break-words">{value}</span>
    </div>
  )
}

/** The rest of the row above's value, in a muted line under it. */
function PhoneRowDetail({ children }: { children: ReactNode }) {
  return (
    <div className="pt-0.5 pb-1 text-right text-xs break-words text-muted-foreground">
      {children}
    </div>
  )
}

function VersionValue({ version }: { version: string | null }) {
  return version ? (
    <MonoChip>{version}</MonoChip>
  ) : (
    <span className="text-muted-foreground">unavailable</span>
  )
}

function GeoipHeader({ name, state }: { name: string; state: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-border/40 py-1.5">
      <span className="text-sm font-medium">{name}</span>
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        {state}
      </span>
    </div>
  )
}

/** One section as a summary row that opens on tap to show its values. */
function SummarySection({
  icon: Icon,
  title,
  summary,
  children,
}: {
  icon: React.ComponentType<{ className?: string }>
  title: string
  summary: SectionSummary
  children: ReactNode
}) {
  return (
    <Collapsible
      defaultOpen={startsOpen(summary)}
      className="border-b border-border/50 last:border-b-0"
    >
      <CollapsibleTrigger className="group flex min-h-15 w-full items-center gap-3 border-border/50 px-3.5 py-2.5 text-left data-[state=open]:border-b">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10">
          <Icon className="size-4 text-primary" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">{title}</span>
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {summary.tone && <StatusLed tone={summary.tone} />}
            <span className="truncate">{summary.text}</span>
          </span>
        </span>
        <ChevronDown
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180"
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="pt-0.5 pr-3.5 pb-2.5 pl-[62px]">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  )
}

function PhoneDatabaseValues({ database }: { database: AboutResponse["database"] }) {
  const status = migrationStatus(database)
  const shortPostgres = database.postgresVersion && shortPostgresVersion(database.postgresVersion)
  return (
    <>
      <PhoneRow label="PostgreSQL" value={<VersionValue version={shortPostgres} />} />
      {shortPostgres !== database.postgresVersion && (
        <PhoneRowDetail>{database.postgresVersion}</PhoneRowDetail>
      )}
      <PhoneRow
        label="TimescaleDB"
        value={<VersionValue version={database.timescaledbVersion} />}
      />
      <PhoneRow label="PostGIS" value={<VersionValue version={database.postgisVersion} />} />
      <PhoneRow
        label="Migration"
        value={
          status === "unavailable" ? (
            <span className="text-muted-foreground">unavailable</span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <StatusLed tone={status === "at-head" ? "emerald" : "amber"} />
              {status === "at-head" ? "at head" : "differs from this build"}
            </span>
          )
        }
      />
      {database.migrationRevision && (
        <PhoneRowDetail>
          {database.migrationName && <>{database.migrationName} </>}
          <MonoChip>{database.migrationRevision}</MonoChip>
        </PhoneRowDetail>
      )}
      {status === "differs" && (
        <PhoneRowDetail>
          build ships <MonoChip>{database.migrationHead}</MonoChip>
        </PhoneRowDetail>
      )}
    </>
  )
}

function PhoneGeoipValues({ about }: { about: AboutResponse }) {
  const city = geoipFreshness(about.geoip.available, about.geoip.ageDays, about.geoipProvider)
  const cityPath = splitPath(about.geoip.dbPath)
  const asn = geoipFreshness(about.geoipAsn.available, about.geoipAsn.ageDays, about.geoipProvider)
  const asnPath = splitPath(about.geoipAsn.dbPath)
  return (
    <>
      <PhoneRow label="Source" value={geoipLabel(about.geoipProvider, about.geoipSource)} />
      <GeoipHeader
        name="City"
        state={
          <>
            <StatusLed tone={city.tone} />
            {city.label}
          </>
        }
      />
      <PhoneRow label="Build date" value={buildDateLabel(about.geoip.buildDate)} />
      <PhoneRow label="File" value={<MonoChip>{cityPath.fileName}</MonoChip>} />
      {cityPath.folder && <PhoneRowDetail>in {cityPath.folder}</PhoneRowDetail>}
      <div className="mt-2.5">
        <GeoipHeader
          name="ASN"
          state={
            <>
              <StatusLed tone={asn.tone} />
              {asn.label}
            </>
          }
        />
        <PhoneRow label="Build date" value={buildDateLabel(about.geoipAsn.buildDate)} />
        <PhoneRow label="File" value={<MonoChip>{asnPath.fileName}</MonoChip>} />
        {asnPath.folder && asnPath.folder !== cityPath.folder && (
          <PhoneRowDetail>in {asnPath.folder}</PhoneRowDetail>
        )}
        {about.asnClassification && (
          <>
            <PhoneRow
              label="Hosting list"
              value={
                <a
                  href={about.asnClassification.sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="tap-area"
                >
                  <span>
                    {about.asnClassification.dataset},{" "}
                    <span className="whitespace-nowrap">
                      {about.asnClassification.entries} ASNs
                      <ExternalLink className="ml-1.5 inline size-3 align-[-1px]" />
                    </span>
                  </span>
                </a>
              }
            />
            <PhoneRowDetail>{about.asnClassification.license} license</PhoneRowDetail>
            <div className="pt-2 text-right">
              <AsnListDialog />
            </div>
          </>
        )}
      </div>
    </>
  )
}

/** Keep credits visible on phones even when all the details are collapsed. */
function PhoneAbout({ about }: { about: AboutResponse }) {
  return (
    <div className="space-y-4">
      <InstallationCard
        app={about.app}
        repository={about.links.repository}
        actions={<VersionCardActions about={about} />}
      />
      <div className="overflow-hidden rounded-xl bg-glass-card ring-1 ring-border shadow-[var(--shadow-card)] backdrop-blur-[2px]">
        <SummarySection icon={Cpu} title="Runtime" summary={runtimeSummary(about.runtime)}>
          <PhoneRow label="Python" value={<VersionValue version={about.runtime.pythonVersion} />} />
          <PhoneRow
            label="Litestar"
            value={<VersionValue version={about.runtime.litestarVersion} />}
          />
          <PhoneRow
            label="APScheduler"
            value={<VersionValue version={about.runtime.apschedulerVersion} />}
          />
        </SummarySection>
        <SummarySection icon={Database} title="Database" summary={databaseSummary(about.database)}>
          <PhoneDatabaseValues database={about.database} />
        </SummarySection>
        <SummarySection icon={Globe2} title="GeoIP databases" summary={geoipSummary(about)}>
          <PhoneGeoipValues about={about} />
        </SummarySection>
        {about.dropLists && (
          <SummarySection
            icon={OctagonX}
            title="DROP lists"
            summary={dropListsSummary(about.dropLists)}
          >
            <PhoneDropListsValues dropLists={about.dropLists} />
          </SummarySection>
        )}
        {about.abuseipdbBlacklist && (
          <SummarySection
            icon={ShieldAlert}
            title="AbuseIPDB blacklist"
            summary={abuseipdbBlacklistSummary(about.abuseipdbBlacklist)}
          >
            <PhoneAbuseIpdbBlacklistValues blacklist={about.abuseipdbBlacklist} />
          </SummarySection>
        )}
      </div>
      <DataAttributionCard />
    </div>
  )
}

export function AboutPage() {
  const { data, isLoading } = useAbout()
  const isMobile = useIsMobile()
  if (isLoading || !data) {
    return (
      <div className="grid gap-4 md:grid-cols-2">
        <Skeleton className="h-24 w-full md:col-span-2" />
        <Skeleton className="h-56 w-full" />
        <Skeleton className="h-56 w-full" />
      </div>
    )
  }

  if (isMobile) return <PhoneAbout about={data} />

  const geoip = geoipFreshness(data.geoip.available, data.geoip.ageDays, data.geoipProvider)
  const asn = geoipFreshness(data.geoipAsn.available, data.geoipAsn.ageDays, data.geoipProvider)
  const dbReachable = data.database.postgresVersion !== null

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <InstallationCard app={data.app} repository={data.links.repository} />

      <Card>
        <CardHeader>
          <div className="flex items-center gap-3">
            <SectionIcon icon={Cpu} />
            <CardTitle>Runtime</CardTitle>
          </div>
        </CardHeader>
        <CardContent>
          <Row label="Python" value={<MonoChip>{data.runtime.pythonVersion}</MonoChip>} />
          <Row
            label="Litestar"
            value={
              data.runtime.litestarVersion ? (
                <MonoChip>{data.runtime.litestarVersion}</MonoChip>
              ) : (
                "unknown"
              )
            }
          />
          <Row
            label="APScheduler"
            value={
              data.runtime.apschedulerVersion ? (
                <MonoChip>{data.runtime.apschedulerVersion}</MonoChip>
              ) : (
                "unknown"
              )
            }
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <SectionIcon icon={Database} />
              <CardTitle>Database</CardTitle>
            </div>
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <StatusLed tone={dbReachable ? "emerald" : "red"} />
              {dbReachable ? "connected" : "unreachable"}
            </span>
          </div>
        </CardHeader>
        <CardContent>
          <Row
            label="PostgreSQL"
            value={
              data.database.postgresVersion ? (
                <MonoChip>{data.database.postgresVersion}</MonoChip>
              ) : (
                <span className="text-muted-foreground">unavailable</span>
              )
            }
          />
          <Row
            label="TimescaleDB"
            value={
              data.database.timescaledbVersion ? (
                <MonoChip>{data.database.timescaledbVersion}</MonoChip>
              ) : (
                <span className="text-muted-foreground">unavailable</span>
              )
            }
          />
          <Row
            label="PostGIS"
            value={
              data.database.postgisVersion ? (
                <MonoChip>{data.database.postgisVersion}</MonoChip>
              ) : (
                <span className="text-muted-foreground">unavailable</span>
              )
            }
          />
          <Row label="Migration" value={<MigrationState database={data.database} />} />
        </CardContent>
      </Card>

      <Card className="md:col-span-2">
        <CardHeader>
          <div className="flex items-center gap-3">
            <SectionIcon icon={Globe2} />
            <CardTitle>GeoIP databases</CardTitle>
          </div>
          <p className="text-sm text-muted-foreground">
            {geoipLabel(data.geoipProvider, data.geoipSource)}
          </p>
        </CardHeader>
        <CardContent>
          <div className="grid gap-x-8 gap-y-4 md:grid-cols-2">
            <div>
              <div className="flex items-center justify-between gap-3 border-b border-border/40 pb-1.5">
                <span className="text-sm font-medium">City</span>
                <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                  <StatusLed tone={geoip.tone} />
                  {geoip.label}
                </span>
              </div>
              <Row label="Build date" value={buildDateLabel(data.geoip.buildDate)} />
              <Row
                label="Age"
                value={
                  data.geoip.ageDays !== null && data.geoip.ageDays !== undefined
                    ? `${data.geoip.ageDays} days`
                    : "unknown"
                }
              />
              <Row label="Path" value={<MonoChip>{data.geoip.dbPath}</MonoChip>} />
            </div>
            <div>
              <div className="flex items-center justify-between gap-3 border-b border-border/40 pb-1.5">
                <span className="text-sm font-medium">ASN</span>
                <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                  <StatusLed tone={asn.tone} />
                  {asn.label}
                </span>
              </div>
              <Row label="Build date" value={buildDateLabel(data.geoipAsn.buildDate)} />
              <Row
                label="Age"
                value={
                  data.geoipAsn.ageDays !== null && data.geoipAsn.ageDays !== undefined
                    ? `${data.geoipAsn.ageDays} days`
                    : "unknown"
                }
              />
              <Row label="Path" value={<MonoChip>{data.geoipAsn.dbPath}</MonoChip>} />
              {data.asnClassification && (
                <>
                  <Row
                    label="Classification list"
                    value={
                      <a
                        href={data.asnClassification.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 hover:underline underline-offset-2"
                      >
                        <MonoChip>
                          {data.asnClassification.dataset} · {data.asnClassification.entries} ASNs ·{" "}
                          {data.asnClassification.license}
                        </MonoChip>
                        <ExternalLink className="h-3 w-3 text-muted-foreground" />
                      </a>
                    }
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                    <p className="max-w-[32ch] text-xs text-muted-foreground">
                      Community list of hosting, VPN, and datacenter operators; matching networks
                      are badged Hosting, the rest show as Other.
                    </p>
                    <AsnListDialog />
                  </div>
                </>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      {data.dropLists && (
        <DropListsCard dropLists={data.dropLists} wide={!data.abuseipdbBlacklist} />
      )}

      {data.abuseipdbBlacklist && (
        <AbuseIpdbBlacklistCard blacklist={data.abuseipdbBlacklist} wide={!data.dropLists} />
      )}

      <DataAttributionCard />

      <Card className="md:col-span-2">
        <CardContent className="flex flex-wrap gap-2 py-4">
          <Button variant="outline" size="sm" asChild>
            <a href={data.links.repository} target="_blank" rel="noopener noreferrer">
              <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
              GitHub repository
            </a>
          </Button>
          <Button variant="outline" size="sm" asChild>
            <a href={data.links.issues} target="_blank" rel="noopener noreferrer">
              <Bug className="mr-1.5 h-3.5 w-3.5" />
              Issue tracker
            </a>
          </Button>
        </CardContent>
      </Card>
    </div>
  )
}
