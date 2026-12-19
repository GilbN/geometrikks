/**
 * Active-decisions table: who is banned, why, and, the part no generic
 * CrowdSec dashboard can show, whether that IP appears in this server's own
 * traffic ("Seen 24h" from the enrichment join). Server-paginated against
 * /crowdsec/decisions, one row per target; origin scope toggles between
 * local and crowd bans.
 */
import { useTableSearchRequest } from "@/lib/table-search-request"
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import { flushSync } from "react-dom"
import { useQueryClient } from "@tanstack/react-query"
import { useRouter } from "@tanstack/react-router"
import { Info, Search, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { PaginationFooter } from "@/components/ui/pagination-footer"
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
import { useNarrowLayout } from "@/components/data/narrow-layout"
import {
  recordMarkIsShown,
  subscribeInspectedRow,
  type RecordStepper,
} from "@/components/ip-inspector/inspected-row"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { useIsMobile } from "@/hooks/use-mobile"
import { fetchCrowdsecDecisions, type CrowdSecDecisionsPage } from "@/lib/api"
import { isValidBanTarget } from "@/lib/crowdsec"
import {
  openableDecisions,
  resolveMark,
  stepFrom,
  walkPages,
  WALK_MAX_PAGES,
  type OpenableDecision,
} from "@/lib/decision-steps"
import {
  queryKeys,
  useCrowdsecAlert,
  useCrowdsecDecisions,
  useCrowdsecStats,
  useCrowdsecStatus,
} from "@/lib/queries"
import { useRecordLink } from "@/hooks/use-record-link"
import {
  decisionLookupRecord,
  parseDecisionAlert,
  type DecisionAlertState,
  type RecordSearch,
} from "@/lib/record-search"
import { cn } from "@/lib/utils"
import { DecisionAlertSheet, type DecisionRef } from "./alert-detail-sheet"
import { BanIpButton } from "./ban-ip-dialog"
import { DecisionGroupRows } from "./decision-group-rows"

const PAGE_SIZES = [10, 25, 50, 100] as const

// The short labels leave room for Ban IP on the tabs' row of a phone.
const ORIGIN_SCOPES = [
  // undefined origins -> the server's local-origins default
  { key: "local", label: "Local", shortLabel: "Local", origins: undefined },
  {
    key: "all",
    label: "All origins",
    shortLabel: "All",
    origins: "crowdsec,cscli,geometrikks,CAPI,lists",
  },
  { key: "capi", label: "Crowd (CAPI)", shortLabel: "Crowd", origins: "CAPI,lists" },
] as const

type OriginScopeKey = (typeof ORIGIN_SCOPES)[number]["key"]

/** Which decision the dock shows, or which alert for a bare alert link. A
 *  lookup keeps its key when it turns into the alert it found. */
function selectionKeyOf(state: DecisionAlertState): string | null {
  if (state === null) return null
  if (state.kind === "lookup" || state.decisionId !== null) return `d:${state.decisionId}`
  return `r:${state.alertId}`
}

interface Resolution {
  selectionKey: string
  paramsKey: string
  decisionId: number | null
}

/** The decision to mark for a selection, or undefined while that can't be
 *  told yet. */
function resolveSelection(
  state: NonNullable<DecisionAlertState>,
  list: readonly OpenableDecision[],
  alert: { data?: { decisions: { id: number | null }[] }; isError: boolean },
): number | null | undefined {
  const onPage = (id: number | null) => list.some((entry) => entry.decisionId === id)
  if (state.decisionId !== null && onPage(state.decisionId)) return state.decisionId
  // A lookup, or a failed one, marks only its own decision.
  if (state.kind === "lookup") return undefined
  if (alert.isError) return null
  if (!alert.data) return undefined
  const ids = alert.data.decisions
    .map((decision) => decision.id)
    .filter((id): id is number => id !== null)
  return resolveMark(list, state.decisionId, ids)?.decisionId ?? null
}

function withKey(current: ReadonlySet<string>, key: string): ReadonlySet<string> {
  return current.has(key) ? current : new Set([...current, key])
}

export function DecisionsTable({ active }: { active: boolean }) {
  const { data: status } = useCrowdsecStatus()
  const isMobile = useIsMobile()
  const [scope, setScope] = useState<OriginScopeKey>("local")
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState<number>(10)
  const stats = useCrowdsecStats()
  const defaults = ORIGIN_SCOPES.find((s) => s.key === scope)?.origins
  const origins =
    scope === "all"
      ? [
          ...new Set([
            ...(defaults?.split(",") ?? []),
            ...(stats.data?.byOrigin ?? [])
              .map((origin) => origin.origin)
              .filter(Boolean)
              .sort(),
          ]),
        ].join(",")
      : defaults
  const [searchInput, setSearchInput] = useState("")
  useTableSearchRequest("decisions", setSearchInput)
  const searchAllOrigins = useCallback((query: string) => {
    setScope("all")
    setSearchInput(query)
    setPage(1)
  }, [])
  useTableSearchRequest("decisions-all", searchAllOrigins)
  const searchRef = useRef<HTMLInputElement>(null)
  const q = useDebouncedValue(searchInput.trim())
  // The server searches every origin for an IP or a range, whatever the tab.
  const searchesEveryOrigin = q !== "" && isValidBanTarget(q)
  const [searchedFor, setSearchedFor] = useState(q)
  if (searchedFor !== q) {
    setSearchedFor(q)
    setPage(1)
  }

  // The walk fetches pages with these same params, so the table reads its
  // answers from the cache after the page changes.
  const sameParams = {
    // The server ignores the tab for an IP or range search; leaving it out
    // of the key keeps a tab switch from refetching the same answer.
    origins: searchesEveryOrigin ? undefined : origins,
    q: q || undefined,
    currentPage: page,
    pageSize,
  }
  const paramsKey = JSON.stringify(sameParams)
  const { data, isLoading, isError, isPlaceholderData } = useCrowdsecDecisions(sameParams)
  const router = useRouter()
  const queryClient = useQueryClient()
  const recordLink = useRecordLink()
  // The endpoints need machine credentials, the same gate as Alert history.
  const alertState =
    active && status?.writeEnabled === true ? parseDecisionAlert(recordLink.search) : null
  const selectionKey = selectionKeyOf(alertState)
  const urlDecision = alertState?.decisionId ?? null
  const [picked, setPicked] = useState<{ decisionId: number; scenario: string } | null>(null)
  const scenarioHint =
    alertState !== null && alertState.decisionId === picked?.decisionId
      ? picked.scenario
      : undefined
  const [layoutRef, narrow] = useNarrowLayout<HTMLDivElement>()

  const total = data?.total ?? 0
  const singleMatch = searchesEveryOrigin && total === 1 && !isPlaceholderData
  const pageCount = Math.max(1, Math.ceil(total / pageSize))

  const list = useMemo(
    () => (data && !isPlaceholderData ? openableDecisions(data.items) : null),
    [data, isPlaceholderData],
  )
  const alertById = useCrowdsecAlert(alertState?.kind === "alert" ? alertState.alertId : null)

  // Set during render, so a step's mark lands in the same commit as its URL.
  // A resolved selection keeps its decision until the selection changes, so
  // a refresh never falls back to another of the alert's decisions.
  const [resolution, setResolution] = useState<Resolution | null>(null)
  if (resolution !== null && resolution.selectionKey !== selectionKey) {
    setResolution(null)
  } else if (resolution === null && alertState !== null && selectionKey !== null && list) {
    const decisionId = resolveSelection(alertState, list, alertById)
    if (decisionId !== undefined) setResolution({ selectionKey, paramsKey, decisionId })
  } else if (
    resolution?.decisionId != null &&
    resolution.paramsKey === paramsKey &&
    list &&
    !list.some((entry) => entry.decisionId === resolution.decisionId)
  ) {
    setResolution({ ...resolution, decisionId: null })
  }
  // Under other params the fallback match doesn't hold, but the decision the
  // URL names keeps its mark while its row shows.
  const markDecisionId =
    resolution === null || resolution.selectionKey !== selectionKey
      ? null
      : resolution.paramsKey === paramsKey
        ? resolution.decisionId
        : urlDecision !== null && list?.some((entry) => entry.decisionId === urlDecision)
          ? urlDecision
          : null
  const markedEntry =
    markDecisionId === null
      ? null
      : (list?.find((entry) => entry.decisionId === markDecisionId) ?? null)

  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(() => new Set())
  const [groupsFor, setGroupsFor] = useState(paramsKey)
  const [openedSingleMatch, setOpenedSingleMatch] = useState<string | null>(null)
  const [lastOpenedFor, setLastOpenedFor] = useState<string | null>(null)
  let singleOpened = openedSingleMatch
  let openedFor = lastOpenedFor
  if (groupsFor !== paramsKey) {
    setGroupsFor(paramsKey)
    setOpenGroups(new Set())
    singleOpened = null
    openedFor = null
  }
  const singleMatchKey =
    singleMatch && data?.items[0] ? `${data.items[0].scope}:${data.items[0].ip}` : null
  if (singleMatchKey !== singleOpened) {
    setOpenedSingleMatch(singleMatchKey)
    if (singleMatchKey !== null) setOpenGroups((current) => withKey(current, singleMatchKey))
  } else if (singleOpened !== openedSingleMatch) {
    setOpenedSingleMatch(singleOpened)
  }
  // A mark that lands on a line opens its group once, so a group collapsed
  // by hand with the mark inside stays collapsed. Other params empty the
  // groups, so the mark opens its group again there.
  const markEntryKey = markedEntry
    ? `${markedEntry.decisionId}@${markedEntry.groupKey}@${markedEntry.inGroup}`
    : null
  if (markEntryKey !== openedFor) {
    setLastOpenedFor(markEntryKey)
    if (markedEntry?.inGroup) setOpenGroups((current) => withKey(current, markedEntry.groupKey))
  } else if (openedFor !== lastOpenedFor) {
    setLastOpenedFor(openedFor)
  }

  const docked = useSyncExternalStore(subscribeInspectedRow, recordMarkIsShown)
  const markedDecisionId = docked ? markDecisionId : null
  const cardRef = useRef<HTMLDivElement | null>(null)
  const markedRow = () =>
    cardRef.current?.querySelector<HTMLElement>('tbody tr[aria-current="true"]') ?? null
  const rowFocused = () =>
    !!document.activeElement?.closest("tr") &&
    !!cardRef.current?.querySelector("tbody")?.contains(document.activeElement)
  // The dock hands focus back after the mark has left the row, so keep the
  // last marked row.
  const lastMarkedRow = useRef<HTMLElement | null>(null)
  const focusLanding = useRef<number | null>(null)
  const scrolledTo = useRef<number | null>(null)
  // The decision a step opened, before the URL names it, so a quick second
  // step goes on from there.
  const steppedTo = useRef<number | null>(null)
  // Another selection or other params start a new generation, and a walk
  // lands only while its generation holds.
  const generation = useRef(0)
  const walking = useRef<number | null>(null)
  const seen = useRef({ urlDecision, selectionKey, paramsKey, searchInput, docked })
  useLayoutEffect(() => {
    const last = seen.current
    // Read before it is cleared: a step's own decision arriving is no change of mind.
    // The search applies 300 ms after an edit, and a walk started before then
    // must not land. Undocked, a landing would push a history entry.
    if (
      (selectionKey !== last.selectionKey && selectionKey !== `d:${steppedTo.current}`) ||
      paramsKey !== last.paramsKey ||
      searchInput !== last.searchInput ||
      (last.docked && !docked)
    )
      generation.current++
    // A walk can land on the decision the URL already names, so its mark
    // arriving ends the step too.
    if (
      urlDecision !== last.urlDecision ||
      selectionKey !== last.selectionKey ||
      (steppedTo.current !== null && markDecisionId === steppedTo.current)
    )
      steppedTo.current = null
    seen.current = { urlDecision, selectionKey, paramsKey, searchInput, docked }
  })
  // A walk that answers after the page is gone lands nowhere.
  useLayoutEffect(
    () => () => {
      generation.current++
    },
    [],
  )

  // Opening the decision the URL already names resolves its mark again under
  // the current page. Another decision does that through its new key, and
  // clearing early would resolve the alert being left again, fallback included.
  // Two steps before a render can go A, C, A. The router then names C, but the
  // table still holds A's resolution and sees no new key.
  const urlNames = useCallback(
    (decisionId: number) =>
      parseDecisionAlert(router.latestLocation.search as RecordSearch)?.decisionId === decisionId ||
      seen.current.urlDecision === decisionId,
    [router],
  )
  const openAlert = useCallback(
    (decision: DecisionRef) => {
      generation.current++
      steppedTo.current = null
      if (urlNames(decision.id)) setResolution(null)
      setPicked({ decisionId: decision.id, scenario: decision.scenario })
      recordLink.open(decisionLookupRecord({ decisionId: decision.id, ip: decision.ip }))
    },
    [recordLink, urlNames],
  )
  const openStep = (target: OpenableDecision) => {
    if (urlNames(target.decisionId)) setResolution(null)
    steppedTo.current = target.decisionId
    setPicked({ decisionId: target.decisionId, scenario: target.scenario })
    recordLink.open(decisionLookupRecord({ decisionId: target.decisionId, ip: target.ip }))
  }
  const stepFromId = () => steppedTo.current ?? markDecisionId
  const pageExists = (step: 1 | -1) => (step === 1 ? page < pageCount : page > 1)
  const stepper: RecordStepper = {
    available: () => {
      const from = stepFromId()
      return !isPlaceholderData && !!list?.some((entry) => entry.decisionId === from)
    },
    can: (step) => {
      const from = stepFromId()
      const next = list && from !== null ? stepFrom(list, from, step) : null
      return next !== null && (next !== "past-page" || pageExists(step))
    },
    step: (step) => {
      // J and K call this with the arrows hidden too, so never step from the old page's rows.
      if (walking.current === generation.current || isPlaceholderData || !list) return true
      const from = stepFromId()
      const next = from === null ? null : stepFrom(list, from, step)
      if (next === null) return false
      if (next !== "past-page") {
        focusLanding.current = rowFocused() ? next.decisionId : null
        if (next.inGroup) setOpenGroups((current) => withKey(current, next.groupKey))
        openStep(next)
        return true
      }
      if (!pageExists(step)) return true
      const startGeneration = generation.current
      // From the router, not the render: a fast second press can start the
      // walk before the first step has rendered.
      const startKey = selectionKeyOf(
        parseDecisionAlert(router.latestLocation.search as RecordSearch),
      )
      const stillOwned = () =>
        generation.current === startGeneration &&
        selectionKeyOf(parseDecisionAlert(router.latestLocation.search as RecordSearch)) ===
          startKey
      walking.current = startGeneration
      void walkPages({
        fromPage: page,
        fromDecisionId: from,
        step,
        pageSize,
        total,
        maxPages: WALK_MAX_PAGES,
        // Not fetchQuery: that joins a refresh in flight, which retries, and
        // a walk stops at the first failed page.
        fetchPage: (n) => {
          const pageParams = { ...sameParams, currentPage: n }
          return fetchCrowdsecDecisions(pageParams).then(async (answer) => {
            // A walk that lost the page must not overwrite fresher rows, and an
            // older refresh of the page must not land over this answer.
            if (!stillOwned()) return answer
            const key = queryKeys.crowdsec.decisions(pageParams)
            await queryClient.cancelQueries({ queryKey: key, exact: true })
            if (stillOwned()) queryClient.setQueryData(key, answer)
            return answer
          })
        },
        stillOwned,
      })
        .then((result) => {
          if (!result || !stillOwned()) return
          // The flush unmounts the old rows, which drops focus to the body.
          focusLanding.current = rowFocused() ? result.target.decisionId : null
          // The page commits before the URL, or the URL resolves its mark
          // against the old page.
          flushSync(() => {
            setPage(result.page)
            setPicked({ decisionId: result.target.decisionId, scenario: result.target.scenario })
          })
          openStep(result.target)
        })
        .finally(() => {
          if (walking.current === startGeneration) walking.current = null
        })
      return true
    },
    rowElement: () =>
      markedRow() ?? (lastMarkedRow.current?.isConnected ? lastMarkedRow.current : null),
  }
  useEffect(() => {
    if (markedDecisionId === null) {
      scrolledTo.current = null
      lastMarkedRow.current = null
      return
    }
    const row = markedRow()
    lastMarkedRow.current = row
    if (!row) return
    if (scrolledTo.current !== markedDecisionId) row.scrollIntoView({ block: "nearest" })
    scrolledTo.current = markedDecisionId
    if (focusLanding.current === markedDecisionId) {
      row.focus({ preventScroll: true })
      focusLanding.current = null
    }
  }, [markedDecisionId, openGroups, data])
  const colCount = narrow ? 1 : status?.writeEnabled ? 9 : 8
  const searchHint =
    q === "" ? "" : decisionSearchHint(searchesEveryOrigin, data, isPlaceholderData)

  return (
    <Card
      ref={(element) => {
        cardRef.current = element
        layoutRef(element)
      }}
      className="py-4 max-md:gap-0 max-md:pt-3"
    >
      <CardHeader className="flex flex-row flex-wrap items-center gap-2 pb-2 max-md:pb-2.5">
        <CardTitle className="mr-auto max-md:basis-full">Active decisions</CardTitle>
        {/* One element on every width, so rotating a phone keeps an open Ban IP
            dialog. Phones give the title its own line and put the button at the
            end of the tabs' row. */}
        {status?.writeEnabled && <BanIpButton className="max-md:order-2 max-md:ml-auto" />}
        <div className="flex flex-wrap items-center gap-2 max-md:order-1">
          <Tabs
            value={scope}
            onValueChange={(value) => {
              setScope(value as OriginScopeKey)
              setPage(1)
            }}
          >
            <TabsList>
              {ORIGIN_SCOPES.map((s) => (
                <TabsTrigger
                  key={s.key}
                  value={s.key}
                  aria-label={isMobile ? s.label : undefined}
                  disabled={searchesEveryOrigin}
                  // Off reads as plain muted text with no selected pill, rather than half-faded.
                  className="disabled:border-transparent! disabled:bg-transparent! disabled:text-muted-foreground! disabled:opacity-100 disabled:shadow-none!"
                >
                  {isMobile ? s.shortLabel : s.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>
        {/* A wide header fits the field beside the tabs. Narrower ones give it
            its own line, so the hint below always starts under the field. */}
        <div className="basis-full max-md:order-3 @4xl/card-header:basis-auto">
          <div className="relative md:w-64">
            <Search
              aria-hidden
              className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              ref={searchRef}
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="IP, range or scenario"
              aria-label="Search active decisions"
              data-page-filter=""
              aria-describedby={searchHint ? "decision-search-scope" : undefined}
              maxLength={200}
              className="pl-8 pr-9 pointer-coarse:h-11 [&::-webkit-search-cancel-button]:hidden"
            />
            {searchInput !== "" && (
              <Button
                variant="ghost"
                size="icon-xs"
                className="absolute right-1 top-1/2 -translate-y-1/2 text-muted-foreground"
                aria-label="Clear search"
                onClick={() => {
                  setSearchInput("")
                  // The button goes away with the text, so focus goes back to the field.
                  searchRef.current?.focus()
                }}
              >
                <X />
              </Button>
            )}
          </div>
        </div>
        {/* Always in the DOM: a live region that appears with its text may not be
            announced. Empty, it stays sr-only so it adds no row gap. */}
        <p
          id="decision-search-scope"
          aria-live="polite"
          className={
            searchHint
              ? "flex basis-full items-start gap-2 px-1 text-xs max-md:order-3 text-muted-foreground @4xl/card-header:justify-end @4xl/card-header:text-right"
              : "sr-only max-md:order-3"
          }
        >
          {searchesEveryOrigin && searchHint && (
            <Info aria-hidden className="mt-px size-3.5 shrink-0" />
          )}
          {searchHint}
        </p>
      </CardHeader>
      {scope === "all" && !searchesEveryOrigin && (stats.isError || stats.isPending) && (
        <p className="px-4 text-sm text-muted-foreground">
          {stats.isError ? (
            <>
              Some origins may be missing.{" "}
              <button className="tap-area underline" onClick={() => void stats.refetch()}>
                Retry
              </button>
            </>
          ) : (
            "Loading origins…"
          )}
        </p>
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
                  <TableHead>IP / value</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Country</TableHead>
                  <TableHead>City</TableHead>
                  <TableHead>Origin</TableHead>
                  <TableHead>Scenario</TableHead>
                  <TableHead>Expires in</TableHead>
                  <TableHead className="text-right">Seen 24h</TableHead>
                  {status?.writeEnabled && <TableHead className="w-10" />}
                </TableRow>
              </TableHeader>
            )}
            <TableBody>
              {isLoading
                ? Array.from({ length: 8 }).map((_, i) => (
                    <TableRow key={i}>
                      {narrow ? (
                        <TableCell className="space-y-2 py-3">
                          <Skeleton className="h-4 w-3/4" />
                          <Skeleton className="h-3 w-1/2" />
                        </TableCell>
                      ) : (
                        Array.from({ length: colCount }).map((_, j) => (
                          <TableCell key={j}>
                            <Skeleton className="h-4 w-full" />
                          </TableCell>
                        ))
                      )}
                    </TableRow>
                  ))
                : data?.items.map((group) => (
                    <DecisionGroupRows
                      key={`${group.scope}:${group.ip}`}
                      open={openGroups.has(`${group.scope}:${group.ip}`)}
                      onOpenChange={(open) => {
                        const key = `${group.scope}:${group.ip}`
                        setOpenGroups((current) => {
                          const next = new Set(current)
                          if (open) next.add(key)
                          else next.delete(key)
                          return next
                        })
                      }}
                      markedDecisionId={markedDecisionId}
                      group={group}
                      writeEnabled={status?.writeEnabled === true}
                      dimmed={isPlaceholderData}
                      narrow={narrow}
                      onOpenAlert={openAlert}
                    />
                  ))}
              {!isLoading && isError && !data && (
                <TableRow>
                  <TableCell colSpan={colCount} className="h-24 text-center text-destructive">
                    Failed to load decisions; the CrowdSec LAPI may be unreachable.
                  </TableCell>
                </TableRow>
              )}
              {!isLoading && !isError && !isPlaceholderData && total === 0 && (
                <TableRow>
                  <TableCell colSpan={colCount} className="h-24 text-center text-muted-foreground">
                    {q
                      ? `No active decisions match "${q}".`
                      : "No active decisions for this origin scope."}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
        <PaginationFooter
          page={page}
          pageCount={pageCount}
          total={total}
          onPageChange={setPage}
          // The counts belong to the last answer until the new one lands.
          disabled={isPlaceholderData}
          pageSize={pageSize}
          pageSizes={[...PAGE_SIZES]}
          onPageSizeChange={(size) => {
            setPageSize(size)
            setPage(1)
          }}
          className="px-3"
        />
      </CardContent>
      <DecisionAlertSheet
        state={alertState}
        scenarioHint={scenarioHint}
        stepper={stepper}
        onClose={recordLink.close}
      />
    </Card>
  )
}

function plural(count: number, noun: string): string {
  return `${count.toLocaleString()} ${noun}${count === 1 ? "" : "s"}`
}

function decisionSearchHint(
  searchesEveryOrigin: boolean,
  data: CrowdSecDecisionsPage | undefined,
  isPlaceholderData: boolean,
): string {
  const settled = data !== undefined && !isPlaceholderData
  if (searchesEveryOrigin) {
    const lead = "An IP or range search covers every origin, so the tabs step aside."
    if (!settled) return lead
    // Count decisions only when every target is on this page.
    const decisions =
      data.items.length === data.total
        ? data.items.reduce((sum, group) => sum + group.decisionCount, 0)
        : undefined
    const counts =
      decisions === undefined
        ? plural(data.total, "target")
        : `${plural(data.total, "target")}, ${plural(decisions, "decision")}`
    return `${lead} ${counts}.`
  }
  const rule = "Matches scenario names and the start of an IP or range."
  return settled ? `${plural(data.total, "target")}. ${rule}` : rule
}
