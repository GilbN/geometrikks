/**
 * Shared filters for the access-logs history table. Like the geo-logs
 * filters and unlike the old component-local state, this lives in the URL
 * search params (shareable filter links): the /access-logs route computes
 * the filter state from its validated search and implements setFilters via
 * router.navigate, then mounts this provider as a plain conduit.
 */
import type { StatusValue } from "./status-filters"
import { createContext, useContext } from "react"
import { DEFAULT_MUTED_SCOPE, type MutedScope } from "./muted-ips"

export interface AccessLogFilterState {
  /** Free-text search across url / referrer / user-agent. */
  search: string
  listed: boolean
  ips: string[]
  ipsExclude: string[]
  /** Exact HTTP Host values, chosen from the facets list. */
  hosts: string[]
  hostsExclude: string[]
  /** Exact server values (the instance that recorded the row), chosen from the facets list. */
  servers: string[]
  serversExclude: string[]
  /** Exact log-format values, chosen from the facets list. */
  logFormats: string[]
  logFormatsExclude: string[]
  /** Autonomous system numbers, chosen from the facets list. */
  asns: number[]
  asnsExclude: number[]
  methods: string[]
  methodsExclude: string[]
  statusCodes: StatusValue[]
  statusCodesExclude: StatusValue[]
  cities: string[]
  citiesExclude: string[]
  countryCodes: string[]
  countryCodesExclude: string[]
}

export const EMPTY_ACCESS_LOG_FILTERS: AccessLogFilterState = {
  search: "",
  listed: false,
  ips: [],
  ipsExclude: [],
  hosts: [],
  hostsExclude: [],
  servers: [],
  serversExclude: [],
  logFormats: [],
  logFormatsExclude: [],
  asns: [],
  asnsExclude: [],
  methods: [],
  methodsExclude: [],
  statusCodes: [],
  statusCodesExclude: [],
  cities: [],
  citiesExclude: [],
  countryCodes: [],
  countryCodesExclude: [],
}

/** How many filter groups are set; drives the mobile drawer's badge. */
export function countActiveAccessLogFilters(filters: AccessLogFilterState): number {
  return (
    Number(filters.listed) +
    (filters.search ? 1 : 0) +
    (filters.ips.length ? 1 : 0) +
    (filters.ipsExclude.length ? 1 : 0) +
    (filters.hosts.length ? 1 : 0) +
    (filters.hostsExclude.length ? 1 : 0) +
    (filters.servers.length ? 1 : 0) +
    (filters.serversExclude.length ? 1 : 0) +
    (filters.logFormats.length ? 1 : 0) +
    (filters.logFormatsExclude.length ? 1 : 0) +
    (filters.asns.length ? 1 : 0) +
    (filters.asnsExclude.length ? 1 : 0) +
    (filters.methods.length ? 1 : 0) +
    (filters.methodsExclude.length ? 1 : 0) +
    (filters.statusCodes.length ? 1 : 0) +
    (filters.statusCodesExclude.length ? 1 : 0) +
    (filters.cities.length ? 1 : 0) +
    (filters.citiesExclude.length ? 1 : 0) +
    (filters.countryCodes.length ? 1 : 0) +
    (filters.countryCodesExclude.length ? 1 : 0)
  )
}

export function hasActiveAccessLogFilters(filters: AccessLogFilterState): boolean {
  return countActiveAccessLogFilters(filters) > 0
}

interface AccessLogFiltersValue {
  filters: AccessLogFilterState
  setFilters: (updater: (prev: AccessLogFilterState) => AccessLogFilterState) => void
  /** The muted IPs scope for this page; the flag is off outside the provider. */
  muted: MutedScope
  /** Flips the per-browser switch. */
  toggleMuted: () => void
}

// Default = empty filters: the table keeps working outside the provider.
const AccessLogFiltersContext = createContext<AccessLogFiltersValue>({
  filters: EMPTY_ACCESS_LOG_FILTERS,
  setFilters: () => {},
  muted: DEFAULT_MUTED_SCOPE,
  toggleMuted: () => {},
})

export function AccessLogFiltersProvider({
  filters,
  setFilters,
  muted,
  toggleMuted,
  children,
}: AccessLogFiltersValue & { children: React.ReactNode }) {
  return (
    <AccessLogFiltersContext.Provider value={{ filters, setFilters, muted, toggleMuted }}>
      {children}
    </AccessLogFiltersContext.Provider>
  )
}

export function useAccessLogFilters() {
  return useContext(AccessLogFiltersContext)
}

export function useMutedScope(): MutedScope {
  return useAccessLogFilters().muted
}
