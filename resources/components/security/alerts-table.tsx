/**
 * Alert history: which scenarios fired, against whom, and what they decided.
 * AlertsTable needs machine credentials and renders only when writeEnabled;
 * AlertHistoryUnavailable takes its place otherwise.
 * Selecting a row opens the alert's context, events and decisions.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import { useNavigate, useRouter, useSearch } from "@tanstack/react-router"
import { useQueryClient } from "@tanstack/react-query"
import { CalendarDays, Loader2, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import { FilterExpandRow, FilterSection } from "@/components/ui/filter-rows"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { cn } from "@/lib/utils"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { FiltersDrawer, useFiltersDrawerCloseForNavigation } from "@/components/ui/filters-drawer"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { usePhoneLayout } from "@/hooks/use-phone-map"
import { useLocalDateKey } from "@/hooks/use-local-date-key"
import {
  resetAlertWindow,
  useCrowdsecAlertProbe,
  useCrowdsecAlertScenarios,
  useCrowdsecAlerts,
  useTrimCrowdsecAlerts,
} from "@/lib/queries"
import { localDateKey } from "@/lib/security-summary"
import type { AlertView } from "@/lib/api"
import { crowdsecErrorMessage, isClientError } from "@/lib/crowdsec-errors"
import {
  ALERT_KIND_OPTIONS,
  activeAlertFilters,
  alertHistoryFooter,
  alertsEmptyMessage,
  ALERT_PAGE_SIZE,
  WHOLE_DAY_MAX_PAGES,
  WHOLE_DAY_PAGE_SIZE,
  WHOLE_DAY_ROW_CAP,
  alertDayLabel,
  alertWindowParams,
  parseAlertDay,
  rangeFromDay,
  wholeDayFooter,
  type AlertRange,
  type AlertSinceKey,
  type DayCutOff,
  groupConsecutiveAlerts,
  isRunOpen,
  onlyScenario,
  pickScenarios,
  scenarioFilterAllowed,
  scenarioOptionLabel,
  scenarioOptions,
  toggleRun,
  type AlertFilterGroup,
  type AlertKindFilter,
} from "@/lib/crowdsec-alerts"
import {
  AlertFilterChips,
  AlertIpFilter,
  AlertKindRadioGroup,
  AlertScenarioFilter,
} from "@/components/security/alert-filter-controls"
import { AlertKindHelp } from "@/components/security/alert-kind-help"
import { AlertRunRows } from "@/components/security/alert-run-rows"
import { useNarrowLayout } from "@/components/data/narrow-layout"
import { IpFilterTargetsProvider } from "@/components/ip-actions/ip-actions-menu"
import { IpMarksProvider } from "@/components/ip-actions/ip-label"
import { singleFilterTarget, type IpRowValues } from "@/lib/ip-filter-targets"
import { AlertDetailSheet } from "@/components/security/alert-detail-sheet"
import { useRecordLink } from "@/hooks/use-record-link"
import { alertRecord, parseAlertRecord } from "@/lib/record-search"
import { useTableSearchRequest } from "@/lib/table-search-request"
import {
  recordMarkIsShown,
  subscribeInspectedRow,
  type RecordStepper,
} from "@/components/ip-inspector/inspected-row"

// The short labels fit the tabs and Filters on one row of a 320px phone.
const SINCE_OPTIONS = [
  { key: "24h", label: "Last 24h", shortLabel: "24h" },
  { key: "168h", label: "Last 7 days", shortLabel: "7d" },
  { key: "720h", label: "Last 30 days", shortLabel: "30d" },
  { key: "today", label: "Today", shortLabel: "Today" },
] as const

type RangeTabKey = (typeof SINCE_OPTIONS)[number]["key"]

/** A local day's date at midnight, for the calendar. */
function dayDate(key: string): Date {
  const [year, month, day] = key.split("-").map(Number)
  return new Date(year, month - 1, day)
}

const FIRST_DAY = new Date(2000, 0, 1)

function DayCalendar({
  selected,
  todayKey,
  onPick,
}: {
  selected: string | null
  todayKey: string
  onPick: (date: Date) => void
}) {
  const today = dayDate(todayKey)
  const picked = selected === null ? undefined : dayDate(selected)
  return (
    <Calendar
      mode="single"
      required
      selected={picked}
      defaultMonth={picked ?? today}
      startMonth={FIRST_DAY}
      endMonth={today}
      disabled={[{ before: FIRST_DAY }, { after: today }]}
      onSelect={onPick}
    />
  )
}

/** The phone's day picker, a row in the Filters drawer. Picking closes the drawer before the URL changes. */
function AlertDayRow({
  selected,
  todayKey,
  onPick,
}: {
  selected: string | null
  todayKey: string
  onPick: (date: Date, closeDrawer?: () => void) => void
}) {
  const closeForNavigation = useFiltersDrawerCloseForNavigation()
  const [open, setOpen] = useState(false)
  return (
    <FilterSection>
      <FilterExpandRow
        label="Day"
        value={
          selected === null ? "Any" : selected === todayKey ? "Today" : alertDayLabel(selected)
        }
        tone={selected === null || selected === todayKey ? undefined : "include"}
        open={open}
        onOpenChange={setOpen}
      >
        <DayCalendar
          selected={selected}
          todayKey={todayKey}
          onPick={(date) => onPick(date, closeForNavigation ?? undefined)}
        />
      </FilterExpandRow>
    </FilterSection>
  )
}

const MACHINE_CREDENTIAL_CODE_CLASS =
  "rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground"

export function AlertHistoryUnavailable() {
  return (
    <Card className="py-4">
      <CardHeader className="pb-2">
        <CardTitle>Alert history</CardTitle>
      </CardHeader>
      <CardContent className="px-6 py-8 text-center text-sm leading-relaxed text-muted-foreground">
        <p>Alert history needs CrowdSec machine credentials.</p>
        <p>
          Set <code className={MACHINE_CREDENTIAL_CODE_CLASS}>CROWDSEC_MACHINE_ID</code> and{" "}
          <code className={MACHINE_CREDENTIAL_CODE_CLASS}>CROWDSEC_MACHINE_PASSWORD</code>, then run
          docker compose up -d.
        </p>
      </CardContent>
    </Card>
  )
}

export function AlertsTable({ active }: { active: boolean }) {
  const router = useRouter()
  const todayKey = useLocalDateKey()
  const daySearch = useSearch({ from: "/security", select: (search) => search.day })
  const navigate = useNavigate({ from: "/security" })
  const queryClient = useQueryClient()
  // The range picked last; a day in the URL shows over it.
  const [baseRange, setBaseRange] = useState<AlertRange>({ kind: "since", since: "24h" })
  const pickedDay = parseAlertDay(daySearch, todayKey)
  const range = rangeFromDay(pickedDay, todayKey, baseRange)
  const wholeDay = range.kind !== "since"
  const windowParams = alertWindowParams(range, todayKey)
  const [calendarOpen, setCalendarOpen] = useState(false)
  const [kind, setKind] = useState<AlertKindFilter>("all")
  const [ip, setIp] = useState<string | undefined>(undefined)
  const [ipText, setIpText] = useState("")
  const filterByIp = useCallback((query: string) => {
    setIpText(query)
    setIp(query)
  }, [])
  useTableSearchRequest("alerts", filterByIp)
  const [scenarios, setScenarios] = useState<string[]>([])
  const [scenarioPickerOpened, setScenarioPickerOpened] = useState(false)
  const phone = usePhoneLayout()
  const kindParam = kind === "all" ? undefined : kind
  const alertParams = {
    ...windowParams,
    kind: kindParam,
    ip,
    scenarios: [...scenarios].sort(),
    pageSize: wholeDay ? WHOLE_DAY_PAGE_SIZE : ALERT_PAGE_SIZE,
  }
  const {
    data,
    isLoading,
    isError,
    error,
    isPlaceholderData,
    hasNextPage,
    fetchNextPage,
    isFetching,
    isFetchingNextPage,
    isFetchNextPageError,
    refetch,
  } = useCrowdsecAlerts(alertParams)
  const backToNewest = useTrimCrowdsecAlerts(alertParams)
  // While another range or day loads, the previous one's rows stand in. They
  // belong to a different window, so the table shows it loading instead.
  const rangeKey = JSON.stringify(windowParams)
  const [loadedRangeKey, setLoadedRangeKey] = useState(rangeKey)
  if (data && !isPlaceholderData && loadedRangeKey !== rangeKey) setLoadedRangeKey(rangeKey)
  const otherRange =
    isPlaceholderData &&
    loadedRangeKey !== rangeKey &&
    (rangeKey.includes("fromTimestamp") || loadedRangeKey.includes("fromTimestamp"))
  const rangeLoading = isLoading || otherRange
  const allAlerts = otherRange ? undefined : data?.pages.flatMap((page) => page.alerts)
  const alerts = wholeDay ? allAlerts?.slice(0, WHOLE_DAY_ROW_CAP) : allAlerts
  const pageCount = otherRange ? 0 : (data?.pages.length ?? 0)
  const rowCount = allAlerts?.length ?? 0
  const lastCursor = otherRange ? null : (data?.pages.at(-1)?.nextCursor ?? null)
  const atCap = rowCount >= WHOLE_DAY_ROW_CAP
  // A day or Today loads its pages on its own, up to the row cap.
  useEffect(() => {
    if (!wholeDay || !hasNextPage || isFetching || isPlaceholderData || isError) return
    if (atCap || pageCount >= WHOLE_DAY_MAX_PAGES) return
    void fetchNextPage()
  }, [
    wholeDay,
    hasNextPage,
    isFetching,
    isPlaceholderData,
    isError,
    atCap,
    pageCount,
    fetchNextPage,
  ])
  const probe = useCrowdsecAlertProbe(
    alertParams,
    lastCursor,
    wholeDay && atCap && !isFetching && !isPlaceholderData,
  )
  let cutOff: DayCutOff = "no"
  if (wholeDay && lastCursor !== null) {
    if (atCap) {
      if (probe.isError) cutOff = "maybe"
      else if (!probe.data) cutOff = null
      else if (probe.data.alerts.length > 0) cutOff = "yes"
      else cutOff = probe.data.nextCursor ? "maybe" : "no"
    } else cutOff = pageCount >= WHOLE_DAY_MAX_PAGES ? "maybe" : null
  }
  // At the cap the cut-off check is still out while cutOff is null.
  const dayLoading =
    wholeDay &&
    !isError &&
    lastCursor !== null &&
    (atCap ? cutOff === null : pageCount < WHOLE_DAY_MAX_PAGES)
  const dayFooter = wholeDay
    ? wholeDayFooter({
        mode: range.kind === "today" ? "today" : "day",
        rowCount: alerts?.length ?? 0,
        pageCount,
        kind,
        isError,
        loading: dayLoading,
        cutOff,
      })
    : null
  const retryable = isError && !isClientError(error)
  const retry = () => void (isFetchNextPageError ? fetchNextPage() : refetch())
  const footer = alertHistoryFooter({
    rowCount: alerts?.length ?? 0,
    pageCount,
    hasNextPage,
    isPlaceholderData,
    kind,
  })
  const showLoadOlder = !wholeDay && footer.showLoadOlder
  const showBackToNewest = !wholeDay && footer.showBackToNewest

  const dropDay = () => {
    if (daySearch === undefined) return
    void navigate({
      search: (previous) => ({ ...previous, day: undefined }),
      replace: true,
      resetScroll: false,
    })
  }
  // A Today reached from today's date in the URL moves to the new day at midnight, like the tab does.
  const lastTodayKey = useRef(todayKey)
  useEffect(() => {
    const previous = lastTodayKey.current
    lastTodayKey.current = todayKey
    if (previous === todayKey || daySearch !== previous) return
    setBaseRange({ kind: "today" })
    void navigate({
      search: (current) => ({ ...current, day: undefined }),
      replace: true,
      resetScroll: false,
    })
  }, [todayKey, daySearch, navigate])
  const shownDay = range.kind === "day" ? range.date : range.kind === "today" ? todayKey : null
  // The chip goes away once the router drops the day, which it renders in a
  // transition, so focus moves to the range that shows again only after that.
  const focusRangeAfterClear = useRef(false)
  useEffect(() => {
    if (range.kind === "day" || !focusRangeAfterClear.current) return
    focusRangeAfterClear.current = false
    cardRef.current
      ?.querySelector<HTMLElement>('[aria-label="Time range"] [aria-selected="true"]')
      ?.focus()
  }, [range.kind])
  const pickDay = (date: Date, closeDrawer?: () => void) => {
    setCalendarOpen(false)
    const key = localDateKey(date)
    if (key === shownDay) return
    const window = alertWindowParams(
      key === todayKey ? { kind: "today" } : { kind: "day", date: key },
      todayKey,
    )
    if ("fromTimestamp" in window) void resetAlertWindow(queryClient, window)
    closeDrawer?.()
    void navigate({
      search: (previous) => ({ ...previous, tab: "alerts", day: key }),
      // On a phone the drawer's own history entry was released, so the pick takes its place.
      replace: closeDrawer !== undefined,
      resetScroll: false,
    })
  }
  const recordLink = useRecordLink()
  // The Decisions tab reads `record` too, so only the tab on screen opens it.
  const selectedId = active ? parseAlertRecord(recordLink.search) : null
  const selected = alerts?.find((alert) => alert.id === selectedId) ?? null
  const openAlert = useCallback(
    (alert: AlertView) => {
      if (alert.id !== null) recordLink.open(alertRecord(alert.id), { tab: "alerts" })
    },
    [recordLink],
  )
  const [layoutRef, narrow] = useNarrowLayout<HTMLDivElement>()
  const [expandedAlertKeys, setExpandedAlertKeys] = useState<ReadonlySet<string>>(() => new Set())

  // A docked alert marks its row and steps through every alert, opening a
  // closed run it lands in. Past the last alert it loads older ones.
  const docked = useSyncExternalStore(subscribeInspectedRow, recordMarkIsShown)
  const markedId = docked ? selectedId : null
  const cardRef = useRef<HTMLDivElement | null>(null)
  const markedRow = () =>
    cardRef.current?.querySelector<HTMLElement>('tbody tr[aria-current="true"]') ?? null
  const rowFocused = () =>
    !!document.activeElement?.closest("tr") &&
    !!cardRef.current?.querySelector("tbody")?.contains(document.activeElement)
  // The dock hands focus back after the mark has left the row, so keep the
  // last marked row.
  const lastMarkedRow = useRef<HTMLElement | null>(null)
  // Read when older alerts arrive, which can be after a close or another pick.
  const shownId = useRef(markedId)
  // The alert a step opened, before the URL names it, so a quick second step
  // goes on from there.
  const steppedTo = useRef<number | null>(null)
  // A step from a focused row moves focus to the row it lands on, and the
  // page scrolls to a marked alert once, not on every run toggle after.
  const focusLanding = useRef<number | null>(null)
  const scrolledTo = useRef<number | null>(null)
  // A close, another alert or other filters start a new generation, and a
  // step that loads older alerts acts only if its generation still holds.
  const paramsKey = JSON.stringify(alertParams)
  const generation = useRef(0)
  const seen = useRef({ selectedId, markedId, paramsKey })
  useLayoutEffect(() => {
    shownId.current = markedId
    const last = seen.current
    // A step's own alert arriving is not a change of mind.
    const stepArrived = selectedId !== null && selectedId === steppedTo.current
    if (
      (selectedId !== last.selectedId && !stepArrived) ||
      (markedId !== last.markedId && !stepArrived) ||
      paramsKey !== last.paramsKey
    )
      generation.current++
    // Any alert opening, the stepped one or another, ends the pending step.
    if (selectedId !== last.selectedId || markedId === null) steppedTo.current = null
    seen.current = { selectedId, markedId, paramsKey }
  })
  // Older alerts that arrive after the page is gone open nothing. In the
  // commit that unmounts it, before a late result can read it.
  useLayoutEffect(
    () => () => {
      shownId.current = null
    },
    [],
  )
  const stepTo = useCallback(
    (alert: AlertView, all: AlertView[]) => {
      const alertRun = groupConsecutiveAlerts(all).find((run) => run.alerts.includes(alert))
      if (alertRun && alertRun.alerts.length > 1)
        setExpandedAlertKeys((current) =>
          isRunOpen(alertRun, current) ? current : toggleRun(current, alertRun),
        )
      steppedTo.current = alert.id
      openAlert(alert)
    },
    [openAlert],
  )
  const loadingOlder = useRef(false)
  const steppable = alerts && !isPlaceholderData ? alerts.filter((alert) => alert.id !== null) : []
  const indexOf = (id: number | null) => steppable.findIndex((alert) => alert.id === id)
  const index = indexOf(selectedId)
  const canLoadOlder = showLoadOlder && !isFetchingNextPage
  const stepper: RecordStepper = {
    available: () => index !== -1,
    can: (step) =>
      index !== -1 && (steppable[index + step] !== undefined || (step === 1 && canLoadOlder)),
    step: (step) => {
      const from = indexOf(steppedTo.current ?? selectedId)
      if (from === -1 || !alerts) return false
      const next = steppable[from + step]
      focusLanding.current = rowFocused() && next ? next.id : null
      if (next) {
        // Stepping on ends a load of older alerts still pending.
        generation.current++
        stepTo(next, alerts)
      } else if (step === 1 && canLoadOlder && !loadingOlder.current) {
        loadingOlder.current = true
        const fromId = steppable[from].id
        const fromGeneration = generation.current
        void fetchNextPage()
          .then((result) => {
            const all = result.data?.pages.flatMap((page) => page.alerts) ?? []
            const older = all.filter((alert) => alert.id !== null)
            const at = older.findIndex((alert) => alert.id === fromId)
            const target = older[at + 1]
            // Closed, another alert opened or the filters changed while the older ones loaded.
            if (at === -1 || !target || shownId.current !== fromId) return
            if (generation.current !== fromGeneration) return
            // The URL changes before the next route loads and this table unmounts.
            const { pathname, search } = router.latestLocation
            if (
              pathname !== "/security" ||
              search.tab !== "alerts" ||
              parseAlertRecord(search) !== fromId
            )
              return
            // Focus moves along only if it is still on a row.
            if (rowFocused()) focusLanding.current = target.id
            stepTo(target, all)
          })
          .finally(() => {
            loadingOlder.current = false
          })
      }
      return true
    },
    rowElement: () =>
      markedRow() ?? (lastMarkedRow.current?.isConnected ? lastMarkedRow.current : null),
  }
  useEffect(() => {
    if (markedId === null) {
      scrolledTo.current = null
      lastMarkedRow.current = null
      return
    }
    const row = markedRow()
    lastMarkedRow.current = row
    if (!row) return
    if (scrolledTo.current !== markedId) row.scrollIntoView({ block: "nearest" })
    scrolledTo.current = markedId
    if (focusLanding.current === markedId) {
      row.focus({ preventScroll: true })
      focusLanding.current = null
    }
  }, [markedId, expandedAlertKeys, alerts])

  const scenarioPickerEnabled = scenarioFilterAllowed(kind)
  const {
    data: scenarioCounts,
    isPending: scenarioCountsPending,
    isError: scenarioCountsFailed,
  } = useCrowdsecAlertScenarios(
    { ...windowParams, kind: kindParam },
    scenarioPickerOpened && scenarioPickerEnabled,
  )
  const countByScenario = useMemo(
    () =>
      new Map(
        scenarioCounts?.map((scenarioCount) => [scenarioCount.scenario, scenarioCount.count]),
      ),
    [scenarioCounts],
  )

  const showOnlyScenario = (scenario: string) => {
    const next = onlyScenario(kind, scenario)
    setKind(next.kind)
    setScenarios(next.scenarios)
  }

  const changeKind = (nextKind: AlertKindFilter) => {
    setKind(nextKind)
    if (!scenarioFilterAllowed(nextKind)) setScenarios([])
  }

  const clearIp = () => {
    setIpText("")
    setIp(undefined)
  }
  const filterTargetsFor = useCallback(
    ({ ip: value }: IpRowValues) => [
      singleFilterTarget({
        noun: "IP",
        value,
        current: ip,
        setValue: (next) => {
          setIpText(next ?? "")
          setIp(next)
        },
      }),
    ],
    [ip],
  )
  const activeFilters = activeAlertFilters({ kind, scenarios, ip })
  const dayFilterCount = range.kind === "day" ? 1 : 0
  const clearFilterGroup = (group: AlertFilterGroup) => {
    if (group === "kind") changeKind("all")
    else if (group === "scenario") setScenarios([])
    else clearIp()
  }
  const clearFilters = () => {
    changeKind("all")
    setScenarios([])
    clearIp()
    if (range.kind === "day") dropDay()
  }

  const scenarioFilter = (inDrawer: boolean) => (
    <AlertScenarioFilter
      inDrawer={inDrawer}
      disabled={!scenarioPickerEnabled}
      options={scenarioOptions(scenarioCounts, scenarios)}
      selected={scenarios}
      onChange={(picked) => setScenarios((current) => pickScenarios(current, picked))}
      labelFor={(scenario) => scenarioOptionLabel(scenario, countByScenario.get(scenario))}
      loading={scenarioCountsPending}
      emptyText={scenarioCountsFailed ? "Could not load scenarios" : "No alerts in this window"}
      onOpenChange={(open) => open && setScenarioPickerOpened(true)}
    />
  )
  const ipFilter = (inDrawer: boolean) => (
    <AlertIpFilter
      inDrawer={inDrawer}
      text={ipText}
      applied={ip}
      onTextChange={setIpText}
      onApply={() => setIp(ipText.trim() || undefined)}
      onClear={clearIp}
    />
  )

  const tabValue: RangeTabKey | "" =
    range.kind === "since" ? range.since : range.kind === "today" ? "today" : ""
  const sinceTabs = (
    <Tabs
      value={tabValue}
      // Tabbing through the tabs must not leave a picked day.
      activationMode="manual"
      onValueChange={(value) => {
        setBaseRange(
          value === "today" ? { kind: "today" } : { kind: "since", since: value as AlertSinceKey },
        )
        dropDay()
      }}
    >
      <TabsList aria-label="Time range">
        {SINCE_OPTIONS.map((option) => (
          <TabsTrigger
            key={option.key}
            value={option.key}
            className="max-[360px]:px-1.5"
            aria-label={phone ? option.label : undefined}
            // The selected tab fires no change, so Today reached from today's date drops it here.
            onClick={
              option.key === "today" && range.kind === "today" && daySearch !== undefined
                ? () => {
                    setBaseRange({ kind: "today" })
                    dropDay()
                  }
                : undefined
            }
          >
            {phone ? option.shortLabel : option.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  )
  const dayChip = range.kind === "day" && (
    <Button
      variant="outline"
      size="sm"
      className="h-8 shrink-0 gap-1.5 border-primary/45 text-primary hover:text-primary pointer-coarse:h-11"
      aria-label={`Clear day, ${alertDayLabel(range.date)}`}
      onClick={() => {
        focusRangeAfterClear.current = true
        dropDay()
      }}
    >
      {alertDayLabel(range.date)}
      <X />
    </Button>
  )
  const calendarButton = (
    <Popover open={calendarOpen} onOpenChange={setCalendarOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="icon"
          className={cn(
            "size-8 shrink-0",
            range.kind === "day" && "border-primary/45 text-primary",
          )}
          aria-label="Pick a day"
        >
          <CalendarDays />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="end">
        <DayCalendar selected={shownDay} todayKey={todayKey} onPick={(date) => pickDay(date)} />
      </PopoverContent>
    </Popover>
  )

  return (
    <Card
      ref={(element) => {
        cardRef.current = element
        layoutRef(element)
      }}
      className="py-4 phone:gap-0 phone:pt-3"
    >
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-2 phone:pb-2.5 max-[360px]:px-3">
        <CardTitle>Alert history</CardTitle>
        {!phone && (
          <div className="flex items-center gap-2">
            {dayChip}
            {sinceTabs}
            {calendarButton}
          </div>
        )}
      </CardHeader>
      {phone ? (
        <div className="flex flex-col gap-2 px-6 pb-2.5 max-[360px]:px-3">
          <div className="flex items-center justify-between gap-2">
            {dayChip || sinceTabs}
            <div onClick={() => setScenarioPickerOpened(true)}>
              <FiltersDrawer
                compact
                activeCount={activeFilters.length + dayFilterCount}
                onClear={clearFilters}
              >
                <AlertKindRadioGroup kind={kind} onChange={changeKind} />
                {scenarioFilter(true)}
                <AlertDayRow selected={shownDay} todayKey={todayKey} onPick={pickDay} />
                {ipFilter(true)}
              </FiltersDrawer>
            </div>
          </div>
          <AlertFilterChips chips={activeFilters} onRemove={clearFilterGroup} />
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 px-6 pb-2 -mt-6">
          <div className="flex items-center gap-1">
            <Tabs value={kind} onValueChange={(value) => changeKind(value as AlertKindFilter)}>
              <TabsList aria-label="Alert kind">
                {ALERT_KIND_OPTIONS.map((option) => (
                  <TabsTrigger key={option.key} value={option.key}>
                    {option.label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            <AlertKindHelp />
          </div>
          <div className="flex items-center gap-2">
            {scenarioFilter(false)}
            {ipFilter(false)}
          </div>
        </div>
      )}
      <CardContent className="px-0 pb-0">
        <div className="overflow-x-auto">
          <Table
            className={cn(
              // The row the docked alert shows.
              "[&_tbody_tr[data-inspected]]:bg-primary/10 [&_tbody_tr[data-inspected]>td:first-child]:shadow-[inset_2px_0_0_var(--color-primary)]",
              narrow && "table-fixed",
            )}
          >
            {!narrow && (
              <TableHeader>
                <TableRow>
                  <TableHead>Time</TableHead>
                  <TableHead>Scenario</TableHead>
                  <TableHead>Source</TableHead>
                  <TableHead>Country</TableHead>
                  <TableHead>AS</TableHead>
                  <TableHead>Machine</TableHead>
                  <TableHead className="text-right">Events</TableHead>
                  <TableHead>Outcome</TableHead>
                </TableRow>
              </TableHeader>
            )}
            <TableBody>
              {rangeLoading
                ? Array.from({ length: 6 }).map((_, i) => (
                    <TableRow key={i}>
                      {narrow ? (
                        <TableCell className="space-y-2 py-3">
                          <Skeleton className="h-4 w-3/4" />
                          <Skeleton className="h-3 w-1/2" />
                        </TableCell>
                      ) : (
                        Array.from({ length: 8 }).map((_, j) => (
                          <TableCell key={j}>
                            <Skeleton className="h-4 w-full" />
                          </TableCell>
                        ))
                      )}
                    </TableRow>
                  ))
                : alerts && (
                    <IpFilterTargetsProvider targetsFor={filterTargetsFor}>
                      <IpMarksProvider>
                        {groupConsecutiveAlerts(alerts).map((alertRun) => (
                          <AlertRunRows
                            key={alertRun.key}
                            run={alertRun}
                            open={isRunOpen(alertRun, expandedAlertKeys)}
                            narrow={narrow}
                            onToggle={() =>
                              setExpandedAlertKeys((current) => toggleRun(current, alertRun))
                            }
                            onOpenAlert={openAlert}
                            markedId={markedId}
                          />
                        ))}
                      </IpMarksProvider>
                    </IpFilterTargetsProvider>
                  )}
              {!rangeLoading && isError && !alerts?.length && (
                <TableRow>
                  <TableCell colSpan={narrow ? 1 : 8} className="h-24 text-center text-destructive">
                    {crowdsecErrorMessage(
                      error,
                      "Failed to load alerts; the CrowdSec LAPI may be unreachable.",
                    )}
                    {wholeDay && retryable && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="ml-3"
                        disabled={isFetching}
                        onClick={retry}
                      >
                        Retry
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              )}
              {!rangeLoading &&
                !isError &&
                alerts?.length === 0 &&
                (!wholeDay || lastCursor === null) && (
                  <TableRow>
                    <TableCell
                      colSpan={narrow ? 1 : 8}
                      className="h-24 text-center text-muted-foreground"
                    >
                      {range.kind === "day" && activeFilters.length === 0
                        ? "No alerts on this day."
                        : alertsEmptyMessage(kind)}
                    </TableCell>
                  </TableRow>
                )}
            </TableBody>
          </Table>
        </div>
        {dayFooter &&
          !rangeLoading &&
          ((alerts?.length ?? 0) > 0 ||
            (!isError && (dayLoading || cutOff === "yes" || cutOff === "maybe"))) && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-3 text-xs text-muted-foreground">
              <span>{dayFooter.text}</span>
              {dayFooter.showRefresh && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={isFetching}
                  onClick={() => void backToNewest()}
                >
                  Refresh
                </Button>
              )}
              {isError && (alerts?.length ?? 0) > 0 && (
                <>
                  <span className="text-destructive">
                    {crowdsecErrorMessage(error, "Failed to load the rest of the day.")}
                  </span>
                  {retryable && (
                    <Button variant="outline" size="sm" disabled={isFetching} onClick={retry}>
                      Retry
                    </Button>
                  )}
                </>
              )}
            </div>
          )}
        {!dayFooter && !rangeLoading && alerts && alerts.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-3 text-xs text-muted-foreground">
            <span>{footer.text}</span>
            {showLoadOlder && (
              <Button
                variant="outline"
                size="sm"
                disabled={isFetchingNextPage}
                onClick={() => void fetchNextPage()}
              >
                {isFetchingNextPage && (
                  <Loader2 data-icon="inline-start" className="animate-spin" />
                )}
                Load older
              </Button>
            )}
            {showBackToNewest && (
              <Button
                variant="outline"
                size="sm"
                disabled={isFetchingNextPage}
                onClick={() => void backToNewest()}
              >
                Back to newest
              </Button>
            )}
            {isFetchNextPageError && (
              <span className="text-destructive">
                {crowdsecErrorMessage(error, "Failed to load older alerts.")}
              </span>
            )}
          </div>
        )}
      </CardContent>
      <IpFilterTargetsProvider targetsFor={filterTargetsFor}>
        <AlertDetailSheet
          alertId={selectedId}
          alert={selected}
          stepper={stepper}
          onOpenChange={(open) => !open && recordLink.close()}
          onFilterScenario={showOnlyScenario}
        />
      </IpFilterTargetsProvider>
    </Card>
  )
}
