/**
 * Filter controls for both Error Logs tabs: a FilterBar on desktop and a
 * FiltersDrawer on phones, over the URL state in ErrorLogFiltersContext.
 */
import { useEffect, useRef, useState } from "react"
import {
  AlertTriangle,
  ArrowRight,
  Blocks,
  Code,
  Component,
  FileText,
  Flag,
  Globe,
  Hash,
  Layers,
  Link2,
  MapPin,
  Network,
  Search,
  Server,
  Waypoints,
} from "lucide-react"
import { CountryFlag } from "@/components/country-flag"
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
import { useProblemOptions } from "@/components/error-logs/use-problem-options"
import { useAsnLabel } from "@/hooks/use-asn-label"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { useMyIpExclusion } from "@/hooks/use-my-ip-exclusion"
import { usePhoneLayout } from "@/hooks/use-phone-map"
import { countryDisplayName } from "@/lib/country-flags"
import {
  countActiveErrorLogFilters,
  EMPTY_ERROR_LOG_FILTERS,
  useErrorLogFilters,
  type ErrorLogFilterState,
} from "@/lib/error-log-filters-context"
import {
  connectionFilterHint,
  HTTP_VERSIONS,
  isValidConnectionFilter,
  parseConnectionInput,
} from "@/lib/error-logs-search"
import { setDisjointPair } from "@/lib/filter-pairs"
import { normalizeProblemSearch } from "@/lib/error-problem-options"
import { HTTP_METHODS } from "@/lib/http-methods"
import { ipFilterHint, isValidIpFilter } from "@/lib/ip-filter-values"
import { mutedDrawerCounts } from "@/lib/muted-ips"
import {
  optionsState,
  refetchOptionsOnOpen,
  retryFailedOptions,
  type PickerStatus,
} from "@/lib/options-state"
import { useErrorLogFacets } from "@/lib/queries"

type ListKey = "ips" | "ipsExclude"
type StringPair = [
  include: "levels" | "logFormats" | "contexts" | "hosts" | "serverNames" | "servers" | "upstreams",
  exclude:
    | "levelsExclude"
    | "logFormatsExclude"
    | "contextsExclude"
    | "hostsExclude"
    | "serverNamesExclude"
    | "serversExclude"
    | "upstreamsExclude",
]

const IP_HELP = "Takes an address or a CIDR range."
const CONNECTION_HELP = "Takes a proxy connection number."
const SEARCH_PLACEHOLDER = "Message, path, upstream or referrer"
const OPTIONS_FAILED = "Could not load the options."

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
  // Selected ASNs need the facets for their organization labels.
  const facetsEnabled = facetsWanted || filters.asns.length > 0 || filters.asnsExclude.length > 0
  const facetsQuery = useErrorLogFacets({ enabled: facetsEnabled })
  const facets = facetsQuery.data
  const asnLabel = useAsnLabel(facets?.asns)
  // The browser names a country until the facets arrive, as on a shared link.
  const countryName = (code: string) =>
    facets?.countries?.find((c) => c.code === code)?.name ?? countryDisplayName(code)
  const countryLabel = (code: string) => {
    const name = countryName(code)
    return name ? `${name} (${code})` : code
  }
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
  const problems = useProblemOptions(problemsWanted)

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
  const addConnection = (raw: string) => {
    const parsed = parseConnectionInput(raw)
    if (parsed === null || filters.connections.includes(parsed)) return
    setFilters((prev) =>
      prev.connections.includes(parsed)
        ? prev
        : { ...prev, connections: [...prev.connections, parsed] },
    )
  }
  const removeConnection = (value: number) =>
    setFilters((prev) => ({ ...prev, connections: prev.connections.filter((v) => v !== value) }))
  const myIp = useMyIpExclusion(filters.ipsExclude, add("ipsExclude"), (ip) =>
    remove("ipsExclude", ip),
  )

  // Keep include and exclude lists disjoint in the phone drawer, matching the desktop picker.
  const setExclusiveStrings =
    ([includeKey, excludeKey]: StringPair, mode: "include" | "exclude") =>
    (values: string[]) =>
      setFilters((prev): ErrorLogFilterState => {
        const [nextInclude, nextExclude] = setDisjointPair(
          prev[includeKey],
          prev[excludeKey],
          mode,
          values,
        )
        return { ...prev, [includeKey]: nextInclude, [excludeKey]: nextExclude }
      })

  const setExclusiveAsns = (mode: "include" | "exclude") => (values: number[]) =>
    setFilters((prev): ErrorLogFilterState => {
      const [asns, asnsExclude] = setDisjointPair(prev.asns, prev.asnsExclude, mode, values)
      return { ...prev, asns, asnsExclude }
    })

  const urlCount = countActiveErrorLogFilters(filters)
  const { activeCount, clearCount } = mutedDrawerCounts(urlCount, muted.flag)
  const clear = () => {
    setSearchInput("")
    setFilters(() => EMPTY_ERROR_LOG_FILTERS)
  }
  const loadFacets = () => {
    setFacetsWanted(true)
    const facetsOpen = {
      wanted: facetsEnabled,
      state: facetsStatus.state,
      isError: facetsQuery.isError,
      isStale: facetsQuery.isStale,
      isFetching: facetsQuery.isFetching,
    }
    if (refetchOptionsOnOpen(facetsOpen)) void facetsQuery.refetch({ cancelRefetch: false })
  }
  const loadProblems = () => {
    setProblemsWanted(true)
    if (!problems.isBaseQuery) return
    const problemsOpen = {
      wanted: problemsWanted,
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
    if (!problems.isBaseQuery) return
    const problemsFailed = {
      state: problems.status.state,
      isError: problems.isError,
      isFetching: problems.isFetching,
    }
    if (retryFailedOptions(problemsFailed)) problems.retry()
  }

  const countryOptions = facets?.countries?.map((c) => c.code) ?? []
  const asnOptions = facets?.asns?.map((a) => a.asn) ?? []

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
          <TagInput
            onAdd={addConnection}
            validate={isValidConnectionFilter}
            hint={connectionFilterHint}
            placeholder="Connection, e.g. *91402"
            aria-label="Connection"
            className="w-full"
            inputClassName="h-10"
          />
          {filters.connections.length > 0 && (
            <FilterRow>
              {filters.connections.map((conn) => (
                <FilterChip key={conn} value={`*${conn}`} onRemove={() => removeConnection(conn)} />
              ))}
            </FilterRow>
          )}
          <FilterSection label="Show only">
            <FilterListRow
              label="Level"
              onOpen={retryFacets}
              options={facets?.levels ?? []}
              selected={filters.levels}
              onChange={setExclusiveStrings(["levels", "levelsExclude"], "include")}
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
              emptyText={problems.emptyText}
              status={problems.status}
              onSearchChange={problems.setSearch}
              normalizeSearch={normalizeProblemSearch}
              footerNote={problems.footerNote}
            />
            <FilterListRow
              label="Host"
              onOpen={retryFacets}
              search
              options={facets?.hosts ?? []}
              selected={filters.hosts}
              onChange={setExclusiveStrings(["hosts", "hostsExclude"], "include")}
              emptyText="No hosts"
              status={facetsStatus}
            />
            <FilterListRow
              label="Server block"
              onOpen={retryFacets}
              search
              options={facets?.serverNames ?? []}
              selected={filters.serverNames}
              onChange={setExclusiveStrings(["serverNames", "serverNamesExclude"], "include")}
              emptyText="No server blocks"
              status={facetsStatus}
            />
            <FilterListRow
              label="Server"
              onOpen={retryFacets}
              options={facets?.servers ?? []}
              selected={filters.servers}
              onChange={setExclusiveStrings(["servers", "serversExclude"], "include")}
              emptyText="No servers"
              status={facetsStatus}
            />
            <FilterListRow
              label="Upstream"
              onOpen={retryFacets}
              search
              options={facets?.upstreams ?? []}
              selected={filters.upstreams}
              onChange={setExclusiveStrings(["upstreams", "upstreamsExclude"], "include")}
              labelFor={upstreamLabel}
              emptyText="No upstreams"
              status={facetsStatus}
            />
            <FilterListRow
              label="Source format"
              onOpen={retryFacets}
              options={facets?.logFormats ?? []}
              selected={filters.logFormats}
              onChange={setExclusiveStrings(["logFormats", "logFormatsExclude"], "include")}
              emptyText="No formats"
              status={facetsStatus}
            />
            <FilterListRow
              label="Context"
              onOpen={retryFacets}
              search
              options={facets?.contexts ?? []}
              selected={filters.contexts}
              onChange={setExclusiveStrings(["contexts", "contextsExclude"], "include")}
              emptyText="No contexts"
              status={facetsStatus}
            />
            <FilterListRow
              label="Method"
              options={[...HTTP_METHODS]}
              selected={filters.methods}
              onChange={(methods) => setFilters((prev) => ({ ...prev, methods }))}
            />
            <FilterListRow
              label="HTTP version"
              options={[...HTTP_VERSIONS]}
              selected={filters.httpVersions}
              onChange={(httpVersions) => setFilters((prev) => ({ ...prev, httpVersions }))}
            />
            <FilterListRow
              label="Country"
              onOpen={retryFacets}
              search
              iconFor={(code) => <CountryFlag code={code} />}
              options={countryOptions}
              selected={filters.countryCodes}
              onChange={(countryCodes) => setFilters((prev) => ({ ...prev, countryCodes }))}
              labelFor={countryLabel}
              valueFor={(code) => countryName(code) ?? code}
              emptyText="No geo data"
              status={facetsStatus}
            />
            <FilterListRow
              label="City"
              onOpen={retryFacets}
              search
              options={facets?.cities ?? []}
              selected={filters.cities}
              onChange={(cities) => setFilters((prev) => ({ ...prev, cities }))}
              emptyText="No geo data"
              status={facetsStatus}
            />
            <FilterListRow<number>
              label="ASN"
              onOpen={retryFacets}
              search
              options={asnOptions}
              selected={filters.asns}
              onChange={setExclusiveAsns("include")}
              labelFor={asnLabel}
              splitLabel
              emptyText="No ASN data"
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
            <FilterListRow
              label="Level"
              exclude
              onOpen={retryFacets}
              options={facets?.levels ?? []}
              selected={filters.levelsExclude}
              onChange={setExclusiveStrings(["levels", "levelsExclude"], "exclude")}
              emptyText="No levels"
              status={facetsStatus}
            />
            <FilterListRow
              label="Host"
              exclude
              onOpen={retryFacets}
              search
              options={facets?.hosts ?? []}
              selected={filters.hostsExclude}
              onChange={setExclusiveStrings(["hosts", "hostsExclude"], "exclude")}
              emptyText="No hosts"
              status={facetsStatus}
            />
            <FilterListRow
              label="Server block"
              exclude
              onOpen={retryFacets}
              search
              options={facets?.serverNames ?? []}
              selected={filters.serverNamesExclude}
              onChange={setExclusiveStrings(["serverNames", "serverNamesExclude"], "exclude")}
              emptyText="No server blocks"
              status={facetsStatus}
            />
            <FilterListRow
              label="Server"
              exclude
              onOpen={retryFacets}
              options={facets?.servers ?? []}
              selected={filters.serversExclude}
              onChange={setExclusiveStrings(["servers", "serversExclude"], "exclude")}
              emptyText="No servers"
              status={facetsStatus}
            />
            <FilterListRow
              label="Upstream"
              exclude
              onOpen={retryFacets}
              search
              options={facets?.upstreams ?? []}
              selected={filters.upstreamsExclude}
              onChange={setExclusiveStrings(["upstreams", "upstreamsExclude"], "exclude")}
              labelFor={upstreamLabel}
              emptyText="No upstreams"
              status={facetsStatus}
            />
            <FilterListRow
              label="Source format"
              exclude
              onOpen={retryFacets}
              options={facets?.logFormats ?? []}
              selected={filters.logFormatsExclude}
              onChange={setExclusiveStrings(["logFormats", "logFormatsExclude"], "exclude")}
              emptyText="No formats"
              status={facetsStatus}
            />
            <FilterListRow
              label="Context"
              exclude
              onOpen={retryFacets}
              search
              options={facets?.contexts ?? []}
              selected={filters.contextsExclude}
              onChange={setExclusiveStrings(["contexts", "contextsExclude"], "exclude")}
              emptyText="No contexts"
              status={facetsStatus}
            />
            <FilterListRow<number>
              label="ASN"
              exclude
              onOpen={retryFacets}
              search
              options={asnOptions}
              selected={filters.asnsExclude}
              onChange={setExclusiveAsns("exclude")}
              labelFor={asnLabel}
              splitLabel
              emptyText="No ASN data"
              status={facetsStatus}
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
      exclude: filters.levelsExclude,
      onChange: (levels, levelsExclude) =>
        setFilters((prev) => ({ ...prev, levels, levelsExclude })),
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
      emptyText: problems.emptyText,
      status: problems.status,
      onOpen: loadProblems,
      onSearchChange: problems.setSearch,
      normalizeSearch: normalizeProblemSearch,
      footerNote: problems.footerNote,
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
      exclude: filters.hostsExclude,
      onChange: (hosts, hostsExclude) => setFilters((prev) => ({ ...prev, hosts, hostsExclude })),
      labelFor: String,
      mono: true,
      options: facets?.hosts ?? [],
      emptyText: "No hosts",
      status: facetsStatus,
      onOpen: loadFacets,
    }),
    listField({
      id: "serverName",
      label: "Server block",
      icon: Blocks,
      include: filters.serverNames,
      exclude: filters.serverNamesExclude,
      onChange: (serverNames, serverNamesExclude) =>
        setFilters((prev) => ({ ...prev, serverNames, serverNamesExclude })),
      labelFor: String,
      mono: true,
      options: facets?.serverNames ?? [],
      emptyText: "No server blocks",
      status: facetsStatus,
      onOpen: loadFacets,
    }),
    listField({
      id: "server",
      label: "Server",
      icon: Server,
      include: filters.servers,
      exclude: filters.serversExclude,
      onChange: (servers, serversExclude) =>
        setFilters((prev) => ({ ...prev, servers, serversExclude })),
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
      exclude: filters.upstreamsExclude,
      onChange: (upstreams, upstreamsExclude) =>
        setFilters((prev) => ({ ...prev, upstreams, upstreamsExclude })),
      labelFor: upstreamLabel,
      mono: true,
      options: facets?.upstreams ?? [],
      emptyText: "No upstreams",
      status: facetsStatus,
      onOpen: loadFacets,
    }),
    listField({
      id: "format",
      label: "Source format",
      icon: FileText,
      include: filters.logFormats,
      exclude: filters.logFormatsExclude,
      onChange: (logFormats, logFormatsExclude) =>
        setFilters((prev) => ({ ...prev, logFormats, logFormatsExclude })),
      labelFor: String,
      options: facets?.logFormats ?? [],
      emptyText: "No formats",
      status: facetsStatus,
      onOpen: loadFacets,
    }),
    listField({
      id: "context",
      label: "Context",
      icon: Component,
      include: filters.contexts,
      exclude: filters.contextsExclude,
      onChange: (contexts, contextsExclude) =>
        setFilters((prev) => ({ ...prev, contexts, contextsExclude })),
      labelFor: String,
      mono: true,
      options: facets?.contexts ?? [],
      emptyText: "No contexts",
      status: facetsStatus,
      onOpen: loadFacets,
    }),
    listField({
      id: "method",
      label: "Method",
      icon: ArrowRight,
      include: filters.methods,
      onChange: (methods) => setFilters((prev) => ({ ...prev, methods })),
      labelFor: String,
      chipValues: 3,
      options: [...HTTP_METHODS],
    }),
    listField({
      id: "httpVersion",
      label: "HTTP version",
      icon: Code,
      include: filters.httpVersions,
      onChange: (httpVersions) => setFilters((prev) => ({ ...prev, httpVersions })),
      labelFor: String,
      chipValues: 3,
      options: [...HTTP_VERSIONS],
    }),
    typedField({
      id: "connection",
      label: "Connection",
      icon: Link2,
      include: filters.connections.map(String),
      onChange: (next) => {
        const connections = [
          ...new Set(
            next.map(parseConnectionInput).filter((value): value is number => value !== null),
          ),
        ]
        if (
          connections.length === filters.connections.length &&
          connections.every((value, index) => value === filters.connections[index])
        ) {
          return
        }
        setFilters((prev) => ({ ...prev, connections }))
      },
      labelFor: (value) => `*${value}`,
      mono: true,
      validate: isValidConnectionFilter,
      hint: connectionFilterHint,
      placeholder: "*91402",
      help: CONNECTION_HELP,
    }),
    listField({
      id: "country",
      label: "Country",
      icon: Flag,
      include: filters.countryCodes,
      onChange: (countryCodes) => setFilters((prev) => ({ ...prev, countryCodes })),
      labelFor: countryLabel,
      chipValue: (code) => (
        <>
          <CountryFlag code={code} />
          {countryName(code) ?? code}
        </>
      ),
      iconFor: (code) => <CountryFlag code={code} />,
      options: countryOptions,
      emptyText: "No geo data",
      status: facetsStatus,
      onOpen: loadFacets,
    }),
    listField({
      id: "city",
      label: "City",
      icon: MapPin,
      include: filters.cities,
      onChange: (cities) => setFilters((prev) => ({ ...prev, cities })),
      labelFor: String,
      options: facets?.cities ?? [],
      emptyText: "No geo data",
      status: facetsStatus,
      onOpen: loadFacets,
    }),
    listField({
      id: "asn",
      label: "ASN",
      icon: Network,
      include: filters.asns,
      exclude: filters.asnsExclude,
      onChange: (asns, asnsExclude) => setFilters((prev) => ({ ...prev, asns, asnsExclude })),
      labelFor: asnLabel,
      chipValue: (asn) => `AS${asn}`,
      options: asnOptions,
      emptyText: "No ASN data",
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
            className="h-8 w-[280px] pl-8 md:text-[13px]"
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
