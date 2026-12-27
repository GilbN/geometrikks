import {
  cloneElement,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react"
import { Link, useRouter } from "@tanstack/react-router"
import {
  ArrowLeft,
  BarChart3,
  Bug,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  RotateCcw,
  RotateCw,
  type LucideIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { AbuseReportButton } from "@/components/abuse-report/abuse-report-dialog"
import { AbuseIpdbIcon } from "@/components/abuseipdb/abuseipdb-icon"
import { AbuseIpdbReportDialog } from "@/components/abuseipdb/abuseipdb-report-dialog"
import { LocationPlaceholder, LocationPreview } from "@/components/ip-actions/location-preview"
import { canPreview, placeName } from "@/lib/ip-locations"
import { CountryFlag } from "@/components/country-flag"
import { DetailSheet, useRecordWhileClosing } from "@/components/data/detail-sheet"
import { ExternalLink } from "@/components/crowdsec/external-link"
import { IpBanAction } from "@/components/crowdsec/ip-ban-controls"
import { TimeRangePicker } from "@/components/time-range-picker"
import type { CustomTimeRange, TimeRangeValue } from "@/lib/api"
import { bgpAsUrl, crowdsecCtiUrl, isValidIp, winningDecision } from "@/lib/crowdsec"
import { cn } from "@/lib/utils"
import { formatTs } from "@/lib/datetime"
import {
  useInspectOnNavigate,
  useIpInspector,
  onIpInspectorOpen,
  useIpInspectorActions,
  useIpInspectorDock,
  useIpInspectorOrigin,
  useRecordReturn,
} from "@/lib/ip-inspector"
import { useShortcutAction } from "@/components/shortcuts/keyboard-shortcuts"
import { moveRow } from "@/components/data/table-shortcuts"
import { abuseipdbCheckUrl, isPublicIp } from "@/lib/abuseipdb"
import { useCoverBar } from "@/lib/phone-chrome"
import { zoomLogWindow } from "@/lib/request-investigation"
import { usePhoneLayout, usePhoneMapSide } from "@/hooks/use-phone-map"
import {
  useAbuseIpdbCheck,
  useAbuseIpdbStatus,
  useCrowdsecStatus,
  useIpDecisions,
  useIpLatestAlert,
  useIpLocations,
  useIpProfile,
} from "@/lib/queries"
import { useTimeRange } from "@/lib/time-range-context"
import { rangeSubtitle } from "@/lib/time-range-labels"
import { DockToggle, InspectorDock, useLastPageFocus } from "./inspector-dock"
import {
  canStepInspectedRow,
  claimInspectedRow,
  inspectedRowElement,
  inspectedRowFrame,
  keepInspectedRowFor,
  inspectedRowInTable,
  inspectedRowVersion,
  setInspectedRow,
  setInspectedRowMarkShown,
  stepInspectedRow,
  subscribeInspectedRow,
  trackRowInteraction,
} from "./inspected-row"
import { IpLatestRequests } from "./ip-latest-requests"
import { IpLocationsBlock } from "./ip-locations-block"
import { IpProxyErrors } from "./ip-proxy-errors"
import { InspectorBadges } from "./inspector-badges"
import { IpStatsBlock } from "./ip-stats-block"
import { IpTopList } from "./ip-top-list"
import { banAlertTime, computeSignals } from "./signals"

export function IpInspectorSheet() {
  const { ip, close } = useIpInspector()
  const { canDock, docked, setDocked } = useIpInspectorDock()
  const { range, customRange, setRange, zoomRange, logWindow } = useTimeRange()
  const side = usePhoneMapSide()
  const open = ip !== undefined
  const shownIp = useRecordWhileClosing(ip, open)
  const valid = shownIp !== undefined && isValidIp(shownIp)
  useCoverBar(open && side)

  const lastPageFocus = useLastPageFocus()
  const [focusDockToggle, setFocusDockToggle] = useState(false)
  const dock = () => {
    setFocusDockToggle(true)
    setDocked(true)
  }
  const undock = () => {
    setFocusDockToggle(false)
    setDocked(false)
  }

  // What was selected before the first bar zoom, so "Back" restores it exactly.
  // Kept while the docked inspector switches IPs, since the zoom set the page's range too.
  const [beforeZoom, setBeforeZoom] = useState<ZoomOrigin | null>(null)
  useEffect(() => {
    if (open) return
    setBeforeZoom(null)
    setFocusDockToggle(false)
  }, [open])
  // A range picked anywhere else replaces the zoom, and Back would undo that pick.
  useEffect(() => {
    setBeforeZoom((prev) =>
      prev &&
      range === "custom" &&
      customRange?.from === prev.zoomed.from &&
      customRange?.to === prev.zoomed.to
        ? prev
        : null,
    )
  }, [range, customRange])
  const zoomTo = (from: string, to: string) => {
    const zoomed = logWindow
      ? zoomLogWindow(logWindow, { start: Date.parse(from), end: Date.parse(to) })
      : { from, to }
    if (!zoomed) return
    setBeforeZoom((prev) => ({ ...(prev ?? { range, customRange }), zoomed }))
    zoomRange(zoomed)
  }
  const restore = () => {
    if (!beforeZoom) return
    if (beforeZoom.range === "custom" && beforeZoom.customRange) zoomRange(beforeZoom.customRange)
    else setRange(beforeZoom.range)
    setBeforeZoom(null)
  }

  // The table row this IP came from, for the row mark and the step arrows.
  useEffect(() => trackRowInteraction(), [])
  useEffect(() => {
    const stop = onIpInspectorOpen(claimInspectedRow)
    return () => {
      stop()
      setInspectedRow(null)
    }
  }, [])
  // Focus leaving with the dock goes back to the marked row, or to the control
  // in it that opened the inspector. After a few steps that row can be far
  // from the opener.
  const returnFocus = () => {
    const row = inspectedRowElement()
    const last = lastPageFocus()
    return row && !(last && row.contains(last)) ? row : last
  }
  // Back, Forward and closing change the IP without an open.
  useLayoutEffect(() => keepInspectedRowFor(ip), [ip])
  useLayoutEffect(() => {
    setInspectedRowMarkShown(open && docked)
    return () => setInspectedRowMarkShown(false)
  }, [open, docked])
  const { open: inspect } = useIpInspectorActions()
  const stepping = open && docked
  // Without a row to step from, J and K move row focus as usual.
  useShortcutAction("row-next", stepping ? () => stepInspectedRow(1, inspect) || moveRow(1) : null)
  useShortcutAction(
    "row-previous",
    stepping ? () => stepInspectedRow(-1, inspect) || moveRow(-1) : null,
  )

  const title = (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="inline-flex min-w-0 items-center gap-2">
        <span className="font-mono tracking-normal wrap-anywhere">{shownIp}</span>
        {valid && <HeaderBanAction ip={shownIp} />}
      </span>
      {valid && <SheetRangeControls beforeZoom={beforeZoom} onRestore={restore} />}
    </span>
  )
  const router = useRouter()
  const fromRecord = useRecordReturn()
  const backToRecord = () => {
    // The link leaves the header a render before the dock closes, which would
    // drop focus to the body before the dock could hand it back.
    if (docked) returnFocus()?.focus({ preventScroll: true })
    router.history.back()
  }
  const topLine = fromRecord ? (
    <BackToRecord label={fromRecord.label} onBack={backToRecord} />
  ) : undefined
  const description = valid ? undefined : "Not a valid IP address"
  const footer = valid ? <IpInspectorFooter ip={shownIp} /> : undefined
  const body = valid ? (
    <IpInspectorBody ip={shownIp} onZoom={zoomTo} />
  ) : (
    <p className="text-sm text-muted-foreground">Not a valid IP address.</p>
  )

  return (
    <>
      {open && valid && isPublicIp(ip) && <InspectorScore key={ip} ip={ip} />}
      <DetailSheet
        historyEntry={false}
        open={open && !docked}
        onOpenChange={(next) => !next && close()}
        topLine={topLine}
        title={title}
        description={description}
        footer={footer}
        actions={canDock && <DockToggle docked={false} onDockedChange={dock} />}
        returnFocus={lastPageFocus}
        className="sm:w-[min(36rem,100vw)] sm:max-w-xl"
      >
        {body}
      </DetailSheet>
      {open && docked && (
        <InspectorDock
          topLine={topLine}
          title={title}
          description={description}
          footer={footer}
          actions={
            <>
              <RowStepButtons onStep={(step) => stepInspectedRow(step, inspect)} />
              <DockToggle docked onDockedChange={undock} />
            </>
          }
          onClose={close}
          returnFocus={returnFocus}
          focusToggle={focusDockToggle}
          contentKey={ip}
        >
          {body}
        </InspectorDock>
      )}
    </>
  )
}

/** Back to the record the inspector took over from, the entry below this one. */
function BackToRecord({ label, onBack }: { label: string; onBack: () => void }) {
  return (
    <div className="-mt-1 -ml-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
      <Button
        variant="ghost"
        size="sm"
        className="h-6 max-w-full gap-1 bg-muted/60 px-1.5 text-xs font-normal text-foreground pointer-coarse:h-9"
        aria-label={`Back to ${label}`}
        onClick={onBack}
      >
        <ArrowLeft className="size-3.5" />
        <span className="truncate">{label}</span>
      </Button>
      <span aria-hidden="true">Back returns here</span>
    </div>
  )
}

/** Previous and next row's IP, shown when the IP came from a log table row. */
function RowStepButtons({ onStep }: { onStep: (step: 1 | -1) => void }) {
  useSyncExternalStore(subscribeInspectedRow, inspectedRowVersion)
  // A refresh can turn the footer's Next on while the rows stay the same.
  const frame = inspectedRowFrame()
  const [, footerChanged] = useReducer((count: number) => count + 1, 0)
  useEffect(() => {
    if (!frame) return
    const observer = new MutationObserver(footerChanged)
    observer.observe(frame, {
      subtree: true,
      attributes: true,
      attributeFilter: ["disabled", "data-page", "data-pending"],
    })
    const footer = frame.querySelector(":scope > footer")
    if (footer) observer.observe(footer, { childList: true })
    return () => observer.disconnect()
  }, [frame])
  if (!inspectedRowInTable()) return null
  // aria-disabled rather than disabled, so a button that reaches the end keeps focus.
  const button = (step: 1 | -1) => {
    const can = canStepInspectedRow(step)
    const label = step === 1 ? "Next IP in the table" : "Previous IP in the table"
    const Icon = step === 1 ? ChevronRight : ChevronLeft
    return (
      <Button
        variant="ghost"
        size="icon-sm"
        className="-my-1.5 aria-disabled:cursor-default aria-disabled:opacity-50 pointer-coarse:-my-3 pointer-coarse:size-11"
        title={label}
        aria-label={label}
        aria-disabled={!can}
        data-row-step=""
        onClick={() => can && onStep(step)}
      >
        <Icon />
      </Button>
    )
  }
  return (
    <>
      {button(-1)}
      {button(1)}
    </>
  )
}

function sheetSubtitle(range: TimeRangeValue, customRange: CustomTimeRange | null): string {
  if (range === "custom" && customRange) {
    return `${formatTs(customRange.from, "hourly")} to ${formatTs(customRange.to, "hourly")}`
  }
  return rangeSubtitle(range)
}

type RangeSelection = { range: TimeRangeValue; customRange: CustomTimeRange | null }
type ZoomOrigin = RangeSelection & { zoomed: { from: string; to: string } }

/** The sheet subtitle doubles as the range picker; "Back" appears only after a bar zoom. */
function SheetRangeControls({
  beforeZoom,
  onRestore,
}: {
  beforeZoom: RangeSelection | null
  onRestore: () => void
}) {
  const { range, customRange } = useTimeRange()
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-3 tracking-normal">
      <TimeRangePicker
        trigger={
          <Button
            variant="ghost"
            size="sm"
            className="h-auto max-w-full gap-1 p-0 text-left text-sm font-normal whitespace-normal text-muted-foreground hover:bg-transparent hover:text-foreground"
          >
            {sheetSubtitle(range, customRange)}
            <ChevronDown className="size-3.5" />
          </Button>
        }
      />
      {beforeZoom && (
        <Button
          size="sm"
          variant="ghost"
          className="h-auto min-h-6 max-w-full gap-1 px-1.5 text-left text-xs whitespace-normal"
          onClick={onRestore}
        >
          <RotateCcw className="size-3" />
          Back to {sheetSubtitle(beforeZoom.range, beforeZoom.customRange)}
        </Button>
      )}
    </span>
  )
}

// Shares the decisions query with the body via the query key; no second fetch.
function HeaderBanAction({ ip }: { ip: string }) {
  const decisions = useIpDecisions(ip)
  return <IpBanAction ip={ip} decision={winningDecision(decisions.data)?.type ?? null} />
}

// Only this observer starts a check. Docking remounts the body, and changing
// IPs on a single observer would retry failed checks on the way back.
function InspectorScore({ ip }: { ip: string }) {
  const enabled = useAbuseIpdbStatus().data?.enabled === true
  useAbuseIpdbCheck(ip, enabled)
  return null
}

function IpInspectorBody({
  ip,
  onZoom,
}: {
  ip: string
  onZoom: (from: string, to: string) => void
}) {
  const profileQuery = useIpProfile(ip)
  const crowdsecEnabled = useCrowdsecStatus().data?.enabled ?? false
  const decisions = useIpDecisions(ip)
  const latestAlert = useIpLatestAlert(ip)
  const locations = useIpLocations(ip)
  const origin = useIpInspectorOrigin()
  const side = usePhoneMapSide()

  const profile = profileQuery.data
  const decision = winningDecision(decisions.data)
  const banned = decision?.type === "ban"
  const banCreatedAt = banAlertTime(ip, decision?.type, latestAlert.data)
  const places = locations.data?.items ?? []
  const primary = places.find((place) => place.locationId === origin) ?? places[0]
  const preview = primary && !locations.isError && canPreview(primary) ? primary : undefined
  const asUrl = bgpAsUrl(profile?.asn)
  const signals = profile ? computeSignals({ profile, banned, banCreatedAt }) : []

  return (
    <div className="space-y-4">
      <header className="space-y-2.5">
        <div className="flex flex-col gap-3 phone-side:flex-row phone-side:items-center">
          {locations.isLoading ? (
            <LocationPlaceholder />
          ) : (
            preview && <LocationPreview place={preview} showAccuracy />
          )}
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            {primary && (!preview || side) && (
              <span className="w-full wrap-anywhere font-medium text-foreground">
                <CountryFlag
                  code={primary.countryCode}
                  name={primary.countryName}
                  className="mr-1.5 align-[-1px]"
                />
                {placeName(primary)}
              </span>
            )}
            {profile?.asn != null && asUrl && (
              <ExternalLink className="max-w-full wrap-anywhere phone-side:w-full" href={asUrl}>
                {`AS${profile.asn}${profile.asnOrganization ? ` ${profile.asnOrganization}` : ""}`}
              </ExternalLink>
            )}
            <span className="flex flex-wrap items-center gap-x-1">
              {crowdsecEnabled && (
                <>
                  <ExternalLink href={crowdsecCtiUrl(ip)}>CrowdSec CTI</ExternalLink> ·
                </>
              )}
              <ExternalLink href={abuseipdbCheckUrl(ip)}>AbuseIPDB</ExternalLink>
            </span>
          </div>
        </div>
        <InspectorBadges key={ip} ip={ip} decision={decision} signals={signals} />
      </header>

      <section>
        {profileQuery.isLoading && <Skeleton className="h-40 w-full" />}
        {profileQuery.isError && (
          <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-destructive">
            <span>Could not load the profile{profile ? ", showing the last result" : ""}.</span>
            <Button
              size="sm"
              variant="outline"
              className="h-7 gap-1.5 px-2 text-xs"
              disabled={profileQuery.isFetching}
              onClick={() => void profileQuery.refetch()}
            >
              <RotateCw className={cn("size-3", profileQuery.isFetching && "animate-spin")} />
              {profileQuery.isFetching ? "Retrying" : "Retry"}
            </Button>
          </div>
        )}
        {profile && <IpStatsBlock profile={profile} banCreatedAt={banCreatedAt} onZoom={onZoom} />}
      </section>

      {profile && <IpProxyErrors ip={ip} profile={profile} />}

      {profile && profile.hosts.some((h) => h.host !== null) && (
        <IpTopList
          title="Targets"
          bars
          rows={profile.hosts.map((h) => ({
            label: h.host ?? "(no host)",
            hits: h.hits,
            errorHits: h.errorHits,
          }))}
        />
      )}
      {profile && (
        <IpTopList
          title="Paths"
          rows={profile.paths.map((p) => ({
            prefix: p.host ?? "(no host)",
            label: p.url,
            hits: p.hits,
            errorHits: p.errorHits,
            mono: true,
          }))}
        />
      )}
      {profile && (
        <IpTopList
          title="User agents"
          rows={profile.userAgents.map((u) => ({ label: u.userAgent, hits: u.hits }))}
        />
      )}

      <IpLocationsBlock
        ip={ip}
        rows={places.filter((place) => place.locationId !== primary?.locationId)}
        isLoading={locations.isLoading}
        isError={locations.isError}
      />

      <IpLatestRequests ip={ip} />
    </div>
  )
}

// Reads the profile through the body's query key, so it adds no request.
function IpInspectorFooter({ ip }: { ip: string }) {
  const profile = useIpProfile(ip).data
  const inspect = useInspectOnNavigate(ip)
  const phone = usePhoneLayout()
  const { logWindow } = useTimeRange()
  const reporting = useAbuseIpdbStatus().data?.reportingEnabled === true
  const malformed = profile !== undefined && profile.malformedRequests > 0
  const abuseIpdb = reporting && isPublicIp(ip)
  // Below these widths Analytics, Access logs and the report buttons only
  // share a row without the link icons (a 375px phone with both buttons).
  // Debug logs sends the buttons to a second row, where every icon fits.
  const iconClassName = malformed
    ? undefined
    : abuseIpdb
      ? "@max-[22.25rem]/footer:hidden"
      : "@max-[19.5rem]/footer:hidden"
  return (
    <footer className="@container/footer flex flex-wrap gap-2">
      <FooterLink icon={BarChart3} label="Analytics" iconClassName={iconClassName}>
        <Link to="/analytics" search={{ ip: [ip], inspect }} />
      </FooterLink>
      <FooterLink icon={FileText} label="Access logs" iconClassName={iconClassName}>
        <Link
          to="/access-logs"
          search={{ ip: [ip], inspect: phone ? undefined : inspect, logWindow }}
        />
      </FooterLink>
      {/* Wraps as one piece, so a report button never ends up alone on a row. */}
      <div className={cn("flex gap-2", malformed && "flex-1")}>
        {malformed && (
          <FooterLink icon={Bug} label="Debug logs">
            <Link to="/debug-logs" search={{ ip, malformed: "malformed", inspect }} />
          </FooterLink>
        )}
        <AbuseReportButton
          subject={{ kind: "ip", ip, asn: profile?.asn, organization: profile?.asnOrganization }}
        />
        {abuseIpdb && <AbuseIpdbReportButton key={ip} ip={ip} />}
      </div>
    </footer>
  )
}

function AbuseIpdbReportButton({ ip }: { ip: string }) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  return (
    <>
      <Button
        ref={button}
        size="icon-lg"
        variant="outline"
        onClick={() => setOpen(true)}
        aria-label="Report to AbuseIPDB"
        title="Report to AbuseIPDB"
      >
        <AbuseIpdbIcon />
      </Button>
      <AbuseIpdbReportDialog ip={ip} open={open} onOpenChange={setOpen} returnFocusTo={button} />
    </>
  )
}

/** A footer link, sized like a record sheet's footer buttons. It never
 *  shrinks below its label, so the row wraps instead of truncating. */
function FooterLink({
  icon: Icon,
  label,
  iconClassName,
  children,
}: {
  icon: LucideIcon
  label: string
  iconClassName?: string
  children: ReactElement<{ children?: ReactNode }>
}) {
  return (
    <Button asChild variant="outline" size="lg" className="flex-1" title={label}>
      {cloneElement(
        children,
        undefined,
        <>
          <Icon data-icon="inline-start" className={iconClassName} />
          <span className="truncate">{label}</span>
        </>,
      )}
    </Button>
  )
}
