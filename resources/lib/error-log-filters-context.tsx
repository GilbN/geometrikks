/**
 * Shared filters for the Error Logs tabs. The /error-logs route decodes them
 * from its search params and writes them back through the router; this
 * provider only carries them to the filter bar and the tables.
 */
import { createContext, useContext } from "react"
import { EMPTY_ERROR_LOG_FILTERS, type ErrorLogFilterState } from "./error-logs-search"
import { DEFAULT_MUTED_SCOPE, type MutedScope } from "./muted-ips"

export { EMPTY_ERROR_LOG_FILTERS, type ErrorLogFilterState }

/** How many filter groups are set, the search included. */
export function countActiveErrorLogFilters(filters: ErrorLogFilterState): number {
  return [
    filters.search,
    filters.levels.length,
    filters.levelsExclude.length,
    filters.logFormats.length,
    filters.logFormatsExclude.length,
    filters.contexts.length,
    filters.contextsExclude.length,
    filters.methods.length,
    filters.methodsExclude.length,
    filters.httpVersions.length,
    filters.httpVersionsExclude.length,
    filters.hosts.length,
    filters.hostsExclude.length,
    filters.serverNames.length,
    filters.serverNamesExclude.length,
    filters.servers.length,
    filters.serversExclude.length,
    filters.ips.length,
    filters.ipsExclude.length,
    filters.countryCodes.length,
    filters.countryCodesExclude.length,
    filters.cities.length,
    filters.citiesExclude.length,
    filters.asns.length,
    filters.asnsExclude.length,
    filters.upstreams.length,
    filters.upstreamsExclude.length,
    filters.connections.length,
    filters.connectionsExclude.length,
    filters.problems.length,
    filters.problemsExclude.length,
  ].filter(Boolean).length
}

interface ErrorLogFiltersValue {
  filters: ErrorLogFilterState
  setFilters: (updater: (prev: ErrorLogFilterState) => ErrorLogFilterState) => void
  muted: MutedScope
  toggleMuted: () => void
}

const ErrorLogFiltersContext = createContext<ErrorLogFiltersValue>({
  filters: EMPTY_ERROR_LOG_FILTERS,
  setFilters: () => {},
  muted: DEFAULT_MUTED_SCOPE,
  toggleMuted: () => {},
})

export function ErrorLogFiltersProvider({
  filters,
  setFilters,
  muted,
  toggleMuted,
  children,
}: ErrorLogFiltersValue & { children: React.ReactNode }) {
  return (
    <ErrorLogFiltersContext.Provider value={{ filters, setFilters, muted, toggleMuted }}>
      {children}
    </ErrorLogFiltersContext.Provider>
  )
}

export function useErrorLogFilters() {
  return useContext(ErrorLogFiltersContext)
}
