/**
 * Active-decisions table: who is banned, why, and, the part no generic
 * CrowdSec dashboard can show, whether that IP appears in this server's own
 * traffic ("Seen 24h" from the enrichment join). Server-paginated against
 * /crowdsec/decisions, one row per target; origin scope toggles between
 * local and crowd bans.
 */
import { useTableSearchRequest } from "@/lib/table-search-request"
import { useCallback, useRef, useState } from "react"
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
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { useIsMobile } from "@/hooks/use-mobile"
import type { CrowdSecDecisionsPage } from "@/lib/api"
import { isValidBanTarget } from "@/lib/crowdsec"
import { useCrowdsecDecisions, useCrowdsecStatus } from "@/lib/queries"
import { useRecordLink } from "@/hooks/use-record-link"
import { decisionLookupRecord, parseDecisionAlert } from "@/lib/record-search"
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

export function DecisionsTable({ active }: { active: boolean }) {
  const { data: status } = useCrowdsecStatus()
  const isMobile = useIsMobile()
  const [scope, setScope] = useState<OriginScopeKey>("local")
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState<number>(10)
  const origins = ORIGIN_SCOPES.find((s) => s.key === scope)?.origins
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

  const { data, isLoading, isError, isPlaceholderData } = useCrowdsecDecisions({
    // The server ignores the tab for an IP or range search; leaving it out
    // of the key keeps a tab switch from refetching the same answer.
    origins: searchesEveryOrigin ? undefined : origins,
    q: q || undefined,
    currentPage: page,
    pageSize,
  })
  const recordLink = useRecordLink()
  // The endpoints need machine credentials, the same gate as Alert history.
  const alertState =
    active && status?.writeEnabled === true ? parseDecisionAlert(recordLink.search) : null
  const [picked, setPicked] = useState<{ decisionId: number; scenario: string } | null>(null)
  const openAlert = useCallback(
    (decision: DecisionRef) => {
      setPicked({ decisionId: decision.id, scenario: decision.scenario })
      recordLink.open(decisionLookupRecord({ decisionId: decision.id, ip: decision.ip }))
    },
    [recordLink],
  )
  const scenarioHint =
    alertState !== null && alertState.decisionId === picked?.decisionId
      ? picked.scenario
      : undefined
  const [layoutRef, narrow] = useNarrowLayout<HTMLDivElement>()

  const total = data?.total ?? 0
  const singleMatch = searchesEveryOrigin && total === 1 && !isPlaceholderData
  const pageCount = Math.max(1, Math.ceil(total / pageSize))
  const colCount = narrow ? 1 : status?.writeEnabled ? 9 : 8
  const searchHint =
    q === "" ? "" : decisionSearchHint(searchesEveryOrigin, data, isPlaceholderData)

  return (
    <Card ref={layoutRef} className="py-4 max-md:gap-0 max-md:pt-3">
      <CardHeader className="flex flex-row flex-wrap items-center gap-2 pb-2 max-md:pb-2.5">
        <CardTitle className="mr-auto max-md:basis-full text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
          Active decisions
        </CardTitle>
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
      <CardContent className="px-0 pb-0">
        <div className="overflow-x-auto">
          <Table className={narrow ? "table-fixed" : undefined}>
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
                      // A row that becomes the single match of an IP search remounts open.
                      key={`${group.scope}:${group.ip}:${singleMatch ? "open" : ""}`}
                      defaultOpen={singleMatch}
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
        />
      </CardContent>
      <DecisionAlertSheet
        state={alertState}
        scenarioHint={scenarioHint}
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
