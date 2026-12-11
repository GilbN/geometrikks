/**
 * Shared filters for the geo-logs page (country, city, IP, server and ASN,
 * each with an include and an exclude list). Unlike the analytics filters, the state
 * itself lives in the URL search params (shareable filter links): the
 * /geo-logs route computes the filter state from its validated search and
 * implements setFilters via router.navigate, then mounts this provider as a
 * plain conduit.
 */
import { createContext, useContext } from "react"
import { DEFAULT_MUTED_SCOPE, type MutedScope } from "./muted-ips"

export interface GeoLogFilterState {
  countryCodes: string[]
  cities: string[]
  ips: string[]
  ipsExclude: string[]
  servers: string[]
  asns: number[]
  asnsExclude: number[]
  countryCodesExclude: string[]
  citiesExclude: string[]
  serversExclude: string[]
}

export const EMPTY_GEO_LOG_FILTERS: GeoLogFilterState = {
  countryCodes: [],
  cities: [],
  ips: [],
  ipsExclude: [],
  servers: [],
  asns: [],
  asnsExclude: [],
  countryCodesExclude: [],
  citiesExclude: [],
  serversExclude: [],
}

/** How many filter groups are set; a multi-select counts once however
 * many values it holds. Drives the rail badge and the mobile drawer count. */
export function countActiveGeoLogFilters(filters: GeoLogFilterState): number {
  return (
    (filters.countryCodes.length ? 1 : 0) +
    (filters.cities.length ? 1 : 0) +
    (filters.ips.length ? 1 : 0) +
    (filters.ipsExclude.length ? 1 : 0) +
    (filters.servers.length ? 1 : 0) +
    (filters.asns.length ? 1 : 0) +
    (filters.asnsExclude.length ? 1 : 0) +
    (filters.countryCodesExclude.length ? 1 : 0) +
    (filters.citiesExclude.length ? 1 : 0) +
    (filters.serversExclude.length ? 1 : 0)
  )
}

export function hasActiveGeoLogFilters(filters: GeoLogFilterState): boolean {
  return countActiveGeoLogFilters(filters) > 0
}

interface GeoLogFiltersValue {
  filters: GeoLogFilterState
  setFilters: (updater: (prev: GeoLogFilterState) => GeoLogFilterState) => void
  /** The muted IPs scope for this page; the flag is off outside the provider. */
  muted: MutedScope
  /** Flips the per-browser switch. */
  toggleMuted: () => void
}

// Default = empty filters: hooks keep working outside the provider.
const GeoLogFiltersContext = createContext<GeoLogFiltersValue>({
  filters: EMPTY_GEO_LOG_FILTERS,
  setFilters: () => {},
  muted: DEFAULT_MUTED_SCOPE,
  toggleMuted: () => {},
})

export function GeoLogFiltersProvider({
  filters,
  setFilters,
  muted,
  toggleMuted,
  children,
}: GeoLogFiltersValue & { children: React.ReactNode }) {
  return (
    <GeoLogFiltersContext.Provider value={{ filters, setFilters, muted, toggleMuted }}>
      {children}
    </GeoLogFiltersContext.Provider>
  )
}

export function useGeoLogFilters() {
  return useContext(GeoLogFiltersContext)
}

export function useMutedScope(): MutedScope {
  return useGeoLogFilters().muted
}
