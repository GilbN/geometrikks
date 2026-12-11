/**
 * Shared country/city/IP/host/ASN include and exclude filters for the analytics page.
 * Threaded into the seven analytics hooks (time-series, top-urls,
 * top-user-agents, top-asns, top-ips, top-country-stats, top-city-stats) so
 * the filter bar reshapes every chart and top-list at once.
 *
 * Like the geo-logs filters, the state itself lives in the URL search params
 * (shareable filter links): the /analytics route computes it from its
 * validated search and implements setFilters via router.navigate, then
 * mounts this provider as a plain conduit.
 */
import { createContext, useContext } from "react"
import { DEFAULT_MUTED_SCOPE, type MutedScope } from "./muted-ips"

export interface AnalyticsFilterState {
  countryCodes: string[]
  cities: string[]
  ips: string[]
  ipsExclude: string[]
  hosts: string[]
  hostsExclude: string[]
  asns: number[]
  asnsExclude: number[]
  countryCodesExclude: string[]
  citiesExclude: string[]
}

export const EMPTY_FILTERS: AnalyticsFilterState = {
  countryCodes: [],
  cities: [],
  ips: [],
  ipsExclude: [],
  hosts: [],
  hostsExclude: [],
  asns: [],
  asnsExclude: [],
  countryCodesExclude: [],
  citiesExclude: [],
}

/** How many filter groups are set; a multi-select counts once however
 * many values it holds. Drives the rail badge and the mobile drawer count. */
export function countActiveAnalyticsFilters(filters: AnalyticsFilterState): number {
  return (
    (filters.countryCodes.length ? 1 : 0) +
    (filters.cities.length ? 1 : 0) +
    (filters.ips.length ? 1 : 0) +
    (filters.ipsExclude.length ? 1 : 0) +
    (filters.hosts.length ? 1 : 0) +
    (filters.hostsExclude.length ? 1 : 0) +
    (filters.asns.length ? 1 : 0) +
    (filters.asnsExclude.length ? 1 : 0) +
    (filters.countryCodesExclude.length ? 1 : 0) +
    (filters.citiesExclude.length ? 1 : 0)
  )
}

export function hasActiveAnalyticsFilters(filters: AnalyticsFilterState): boolean {
  return countActiveAnalyticsFilters(filters) > 0
}

interface AnalyticsFiltersValue {
  filters: AnalyticsFilterState
  setFilters: (updater: (prev: AnalyticsFilterState) => AnalyticsFilterState) => void
  /** The muted IPs scope for this page; the flag is off outside the provider. */
  muted: MutedScope
  /** Flips the per-browser switch. */
  toggleMuted: () => void
}

// Default = empty filters: hooks shared with the dashboard keep working
// outside the provider. This contract must not break.
const AnalyticsFiltersContext = createContext<AnalyticsFiltersValue>({
  filters: EMPTY_FILTERS,
  setFilters: () => {},
  muted: DEFAULT_MUTED_SCOPE,
  toggleMuted: () => {},
})

export function AnalyticsFiltersProvider({
  filters,
  setFilters,
  muted,
  toggleMuted,
  children,
}: AnalyticsFiltersValue & { children: React.ReactNode }) {
  return (
    <AnalyticsFiltersContext.Provider value={{ filters, setFilters, muted, toggleMuted }}>
      {children}
    </AnalyticsFiltersContext.Provider>
  )
}

export function useAnalyticsFilters() {
  return useContext(AnalyticsFiltersContext)
}

export function useMutedScope(): MutedScope {
  return useAnalyticsFilters().muted
}
