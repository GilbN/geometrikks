/**
 * Filter controls for both Error Logs tabs: a FilterBar on desktop and a
 * FiltersDrawer on phones, over the URL state in ErrorLogFiltersContext.
 */
import { useEffect, useMemo, useRef, useState } from "react"
import { AlertTriangle, Globe, Hash, Layers, Search, Server, Waypoints } from "lucide-react"
import { ExcludeMyIpButton } from "@/components/data/exclude-my-ip"
import { FilterBar } from "@/components/data/filter-bar"
import { listField, typedField, type FilterBarField } from "@/components/data/filter-bar-fields"
import { FilterRow } from "@/components/data/filter-rail"
import { FilterChip, TagInput } from "@/components/data/tag-input"
import { Input } from "@/components/ui/input"
import {
  FilterExcludedIpRows,
  FilterListRow,
  FilterMutedIpsRow,
  FilterMyIpRow,
  FilterSection,
} from "@/components/ui/filter-rows"
import { FiltersDrawer } from "@/components/ui/filters-drawer"
import { upstreamLabel } from "@/components/error-logs/columns"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { useMyIpExclusion } from "@/hooks/use-my-ip-exclusion"
import { usePhoneLayout } from "@/hooks/use-phone-map"
import {
  countActiveErrorLogFilters,
  EMPTY_ERROR_LOG_FILTERS,
  useErrorLogFilters,
} from "@/lib/error-log-filters-context"
import { ipFilterHint, isValidIpFilter } from "@/lib/ip-filter-values"
import { problemOptionsEnabled } from "@/lib/error-logs-search"
import { mutedDrawerCounts } from "@/lib/muted-ips"
import {
  optionsState,
  refetchOptionsOnOpen,
  retryFailedOptions,
  type PickerStatus,
} from "@/lib/options-state"
import { errorLogFilterFields, useErrorLogFacets, useErrorProblems } from "@/lib/queries"

type ListKey = "ips" | "ipsExclude"

const IP_HELP = "Takes an address or a CIDR range."
const SEARCH_PLACEHOLDER = "Message, path or upstream"
const OPTIONS_FAILED = "Could not load the options."

/** The problems a Problem filter can pick, busiest first, with their signatures as labels. */
function useProblemOptions(enabled: boolean) {
  const { filters, muted } = useErrorLogFilters()
  const { data, isError, isFetching, isPaused, isStale, errorUpdatedAt, refetch } =
    useErrorProblems({
      filters: errorLogFilterFields({ ...filters, problems: [] }),
      currentPage: 1,
      pageSize: 100,
      orderBy: "lines",
      muted,
      enabled,
      holdWhenFailed: true,
    })
  return useMemo(() => {
    const signatures = new Map(data?.items.map((problem) => [problem.key, problem.signature]))
    const status: PickerStatus = {
      state: optionsState({ hasData: !!data, isError, isFetching, isPaused, errorUpdatedAt }),
      errorText: OPTIONS_FAILED,
    }
    return {
      keys: data?.items.map((problem) => problem.key) ?? [],
      label: (key: string) => signatures.get(key) ?? key,
      status,
      isError,
      isStale,
      isFetching,
      retry: () => void refetch({ cancelRefetch: false }),
    }
  }, [data, isError, isFetching, isPaused, isStale, errorUpdatedAt, refetch])
}

/** `leading` goes first in the desktop bar, such as the page's tabs, and `trailing` at its right end. */
export function ErrorLogsFilterBar({
  leading,
  trailing,
}: {
  leading?: React.ReactNode
  trailing?: React.ReactNode
}) {
  const phone = usePhoneLayout()
  const { filters, setFilters, muted, toggleMuted } = useErrorLogFilters()
  const [facetsWanted, setFacetsWanted] = useState(false)
  const [problemsWanted, setProblemsWanted] = useState(false)
  const facetsQuery = useErrorLogFacets({ enabled: facetsWanted })
  const facets = facetsQuery.data
  const facetsStatus: PickerStatus = {
    state: optionsState({
      hasData: !!facets,
      isError: facetsQuery.isError,
      isFetching: facetsQuery.isFetching,
      isPaused: facetsQuery.isPaused,
      errorUpdatedAt: facetsQuery.errorUpdatedAt,
    }),
    errorText: OPTIONS_FAILED,
  }
  const problemsEnabled = problemOptionsEnabled(problemsWanted, filters)
  const problems = useProblemOptions(problemsEnabled)

  // Typing is debounced into the URL; see access-logs-filter-bar.tsx for the two effects.
  const [searchInput, setSearchInput] = useState(filters.search)
  const debouncedSearch = useDebouncedValue(searchInput, 300)
  const lastPushed = useRef(filters.search)
  useEffect(() => {
    if (debouncedSearch === lastPushed.current) return
    lastPushed.current = debouncedSearch
    setFilters((prev) => ({ ...prev, search: debouncedSearch }))
  }, [debouncedSearch, setFilters])
  useEffect(() => {
    if (filters.search === lastPushed.current) return
    lastPushed.current = filters.search
    setSearchInput(filters.search)
  }, [filters.search])

  const add = (key: ListKey) => (value: string) => {
    if (filters[key].includes(value)) return
    setFilters((prev) =>
      prev[key].includes(value) ? prev : { ...prev, [key]: [...prev[key], value] },
    )
  }
  const remove = (key: ListKey, value: string) =>
    setFilters((prev) => ({ ...prev, [key]: prev[key].filter((v) => v !== value) }))
  const myIp = useMyIpExclusion(filters.ipsExclude, add("ipsExclude"), (ip) =>
    remove("ipsExclude", ip),
  )

  const urlCount = countActiveErrorLogFilters(filters)
  const { activeCount, clearCount } = mutedDrawerCounts(urlCount, muted.flag)
  const clear = () => {
    setSearchInput("")
    setFilters(() => EMPTY_ERROR_LOG_FILTERS)
  }
  const loadFacets = () => {
    setFacetsWanted(true)
    const facetsOpen = {
      wanted: facetsWanted,
      state: facetsStatus.state,
      isError: facetsQuery.isError,
      isStale: facetsQuery.isStale,
      isFetching: facetsQuery.isFetching,
    }
    if (refetchOptionsOnOpen(facetsOpen)) void facetsQuery.refetch({ cancelRefetch: false })
  }
  const loadProblems = () => {
    setProblemsWanted(true)
    const problemsOpen = {
      wanted: problemsEnabled,
      state: problems.status.state,
      isError: problems.isError,
      isStale: problems.isStale,
      isFetching: problems.isFetching,
    }
    if (refetchOptionsOnOpen(problemsOpen)) problems.retry()
  }
  const loadOptions = () => {
    loadFacets()
    loadProblems()
  }
  const retryFacets = () => {
    const facetsFailed = {
      state: facetsStatus.state,
      isError: facetsQuery.isError,
      isFetching: facetsQuery.isFetching,
    }
    if (retryFailedOptions(facetsFailed)) void facetsQuery.refetch({ cancelRefetch: false })
  }
  const retryProblems = () => {
    const problemsFailed = {
      state: problems.status.state,
      isError: problems.isError,
      isFetching: problems.isFetching,
    }
    if (retryFailedOptions(problemsFailed)) problems.retry()
  }

  if (phone) {
    return (
      <div className="flex items-center gap-2">
        <ExcludeMyIpButton exclusion={myIp} />
        <FiltersDrawer
          activeCount={activeCount}
          clearCount={clearCount}
          onClear={clear}
          onOpen={loadOptions}
        >
          <Input
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            aria-label="Search"
            placeholder={SEARCH_PLACEHOLDER}
            className="h-10 w-full"
          />
          <TagInput
            onAdd={add("ips")}
            validate={isValidIpFilter}
            hint={ipFilterHint}
            placeholder="203.0.113.7"
            aria-label="Client IP"
            className="w-full"
            inputClassName="h-10"
          />
          {filters.ips.length > 0 && (
            <FilterRow>
              {filters.ips.map((ip) => (
                <FilterChip key={ip} value={ip} onRemove={() => remove("ips", ip)} />
              ))}
            </FilterRow>
          )}
          <FilterSection label="Show only">
            <FilterListRow
              label="Level"
              onOpen={retryFacets}
              options={facets?.levels ?? []}
              selected={filters.levels}
              onChange={(levels) => setFilters((prev) => ({ ...prev, levels }))}
              emptyText="No levels"
              status={facetsStatus}
            />
            <FilterListRow
              label="Problem"
              onOpen={retryProblems}
              search
              options={problems.keys}
              selected={filters.problems}
              onChange={(values) => setFilters((prev) => ({ ...prev, problems: values }))}
              labelFor={problems.label}
              emptyText="No problems"
              status={problems.status}
            />
            <FilterListRow
              label="Host"
              onOpen={retryFacets}
              search
              options={facets?.hosts ?? []}
              selected={filters.hosts}
              onChange={(hosts) => setFilters((prev) => ({ ...prev, hosts }))}
              emptyText="No hosts"
              status={facetsStatus}
            />
            <FilterListRow
              label="Server"
              onOpen={retryFacets}
              options={facets?.servers ?? []}
              selected={filters.servers}
              onChange={(servers) => setFilters((prev) => ({ ...prev, servers }))}
              emptyText="No servers"
              status={facetsStatus}
            />
            <FilterListRow
              label="Upstream"
              onOpen={retryFacets}
              search
              options={facets?.upstreams ?? []}
              selected={filters.upstreams}
              onChange={(upstreams) => setFilters((prev) => ({ ...prev, upstreams }))}
              labelFor={upstreamLabel}
              emptyText="No upstreams"
              status={facetsStatus}
            />
          </FilterSection>
          <FilterSection label="Exclude">
            <FilterMyIpRow exclusion={myIp} />
            <FilterMutedIpsRow scope={muted} onToggle={toggleMuted} />
            <FilterExcludedIpRows
              values={filters.ipsExclude}
              onAdd={add("ipsExclude")}
              onRemove={(ip) => remove("ipsExclude", ip)}
              validate={isValidIpFilter}
              hint={ipFilterHint}
            />
          </FilterSection>
        </FiltersDrawer>
      </div>
    )
  }

  const fields: FilterBarField[] = [
    listField({
      id: "level",
      label: "Level",
      icon: AlertTriangle,
      include: filters.levels,
      onChange: (levels) => setFilters((prev) => ({ ...prev, levels })),
      labelFor: String,
      options: facets?.levels ?? [],
      emptyText: "No levels",
      status: facetsStatus,
      onOpen: loadFacets,
    }),
    listField({
      id: "problem",
      label: "Problem",
      icon: Layers,
      include: filters.problems,
      onChange: (problems) => setFilters((prev) => ({ ...prev, problems })),
      labelFor: problems.label,
      chipValues: 1,
      options: problems.keys,
      emptyText: "No problems",
      status: problems.status,
      onOpen: loadProblems,
    }),
    typedField({
      id: "ip",
      label: "Client IP",
      chipLabel: "IP",
      icon: Hash,
      include: filters.ips,
      exclude: filters.ipsExclude,
      onChange: (ips, ipsExclude) => setFilters((prev) => ({ ...prev, ips, ipsExclude })),
      labelFor: String,
      mono: true,
      validate: isValidIpFilter,
      hint: ipFilterHint,
      placeholder: "203.0.113.7",
      help: IP_HELP,
    }),
    listField({
      id: "host",
      label: "Host",
      icon: Globe,
      include: filters.hosts,
      onChange: (hosts) => setFilters((prev) => ({ ...prev, hosts })),
      labelFor: String,
      mono: true,
      options: facets?.hosts ?? [],
      emptyText: "No hosts",
      status: facetsStatus,
      onOpen: loadFacets,
    }),
    listField({
      id: "server",
      label: "Server",
      icon: Server,
      include: filters.servers,
      onChange: (servers) => setFilters((prev) => ({ ...prev, servers })),
      labelFor: String,
      options: facets?.servers ?? [],
      emptyText: "No servers",
      status: facetsStatus,
      onOpen: loadFacets,
    }),
    listField({
      id: "upstream",
      label: "Upstream",
      icon: Waypoints,
      include: filters.upstreams,
      onChange: (upstreams) => setFilters((prev) => ({ ...prev, upstreams })),
      labelFor: upstreamLabel,
      mono: true,
      options: facets?.upstreams ?? [],
      emptyText: "No upstreams",
      status: facetsStatus,
      onOpen: loadFacets,
    }),
  ]

  return (
    <FilterBar
      label="Error log filters"
      pageId="error-logs"
      leading={leading}
      trailing={trailing}
      search={
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            aria-label="Search"
            placeholder={SEARCH_PLACEHOLDER}
            className="h-8 w-[260px] pl-8 md:text-[13px]"
            data-page-filter=""
          />
        </div>
      }
      fields={fields}
      activeCount={urlCount}
      onClear={clear}
      myIp={myIp}
      muted={muted}
      onToggleMuted={toggleMuted}
    />
  )
}
