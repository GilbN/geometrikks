/** The Debug Logs page's country and city filters, each with an include and an exclude list. */
export interface DebugGeoFilters {
  countries: string[]
  countriesExclude: string[]
  cities: string[]
  citiesExclude: string[]
}

export const EMPTY_DEBUG_GEO_FILTERS: DebugGeoFilters = {
  countries: [],
  countriesExclude: [],
  cities: [],
  citiesExclude: [],
}

/** One per list that has values. */
export function countDebugGeoFilters(filters: DebugGeoFilters): number {
  return (
    (filters.countries.length ? 1 : 0) +
    (filters.countriesExclude.length ? 1 : 0) +
    (filters.cities.length ? 1 : 0) +
    (filters.citiesExclude.length ? 1 : 0)
  )
}
