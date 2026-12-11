import { expect, it } from "vite-plus/test"
import { countDebugGeoFilters, EMPTY_DEBUG_GEO_FILTERS } from "./debug-geo-filters"

it("each list with values counts once", () => {
  expect(countDebugGeoFilters(EMPTY_DEBUG_GEO_FILTERS)).toBe(0)
  for (const key of ["countries", "countriesExclude", "cities", "citiesExclude"] as const) {
    expect(countDebugGeoFilters({ ...EMPTY_DEBUG_GEO_FILTERS, [key]: ["NO", "SE"] })).toBe(1)
  }
  expect(
    countDebugGeoFilters({
      ...EMPTY_DEBUG_GEO_FILTERS,
      countries: ["NO", "SE"],
      citiesExclude: ["Oslo"],
    }),
  ).toBe(2)
})
