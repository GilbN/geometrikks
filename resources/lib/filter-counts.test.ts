import { describe, expect, it } from "vite-plus/test"

import { countActiveAccessLogFilters, EMPTY_ACCESS_LOG_FILTERS } from "./access-log-filters-context"
import {
  countActiveAnalyticsFilters,
  EMPTY_FILTERS,
  hasActiveAnalyticsFilters,
} from "./analytics-filters-context"
import { countActiveErrorLogFilters, EMPTY_ERROR_LOG_FILTERS } from "./error-log-filters-context"
import { countActiveGeoLogFilters, EMPTY_GEO_LOG_FILTERS } from "./geo-log-filters-context"

/** One group is one count, however many values it holds; chips never
 * multiply the badge. */
describe("active filter group counts", () => {
  it("access logs", () => {
    expect(countActiveAccessLogFilters(EMPTY_ACCESS_LOG_FILTERS)).toBe(0)
    expect(
      countActiveAccessLogFilters({
        ...EMPTY_ACCESS_LOG_FILTERS,
        search: "robots",
        ips: ["192.0.2.1", "192.0.2.2", "192.0.2.3"],
        statusCodes: [404, 500],
      }),
    ).toBe(3)
  })

  it("each access log exclude list counts as one group", () => {
    expect(
      countActiveAccessLogFilters({
        ...EMPTY_ACCESS_LOG_FILTERS,
        statusCodesExclude: [101, 0],
        citiesExclude: ["Oslo"],
      }),
    ).toBe(2)
  })

  it.each([
    { methodsExclude: ["GET"] },
    { statusCodesExclude: [0] },
    { logFormatsExclude: ["nginx"] },
    { countryCodesExclude: ["NO"] },
    { citiesExclude: ["Oslo"] },
  ])("counts an access log exclude list alone: %o", (excludeList) => {
    expect(countActiveAccessLogFilters({ ...EMPTY_ACCESS_LOG_FILTERS, ...excludeList })).toBe(1)
  })

  it("geo logs", () => {
    expect(countActiveGeoLogFilters(EMPTY_GEO_LOG_FILTERS)).toBe(0)
    expect(
      countActiveGeoLogFilters({
        ...EMPTY_GEO_LOG_FILTERS,
        countryCodes: ["NO", "SE", "DK"],
        servers: ["edge-01"],
        asns: [13335, 24940],
        asnsExclude: [16509],
      }),
    ).toBe(4)
  })

  it("each geo log exclude list counts as one group", () => {
    expect(
      countActiveGeoLogFilters({
        ...EMPTY_GEO_LOG_FILTERS,
        countryCodesExclude: ["NO"],
        serversExclude: ["edge-1"],
      }),
    ).toBe(2)
  })

  it.each([
    { countryCodesExclude: ["NO"] },
    { citiesExclude: ["Oslo"] },
    { serversExclude: ["edge-1"] },
  ])("counts a geo log exclude list alone: %o", (excludeList) => {
    expect(countActiveGeoLogFilters({ ...EMPTY_GEO_LOG_FILTERS, ...excludeList })).toBe(1)
  })

  it("analytics", () => {
    expect(countActiveAnalyticsFilters(EMPTY_FILTERS)).toBe(0)
    expect(
      countActiveAnalyticsFilters({
        ...EMPTY_FILTERS,
        cities: ["Oslo", "Bergen"],
        ipsExclude: ["198.51.100.8"],
      }),
    ).toBe(2)
  })

  it("analytics hosts count once per list", () => {
    expect(
      countActiveAnalyticsFilters({
        ...EMPTY_FILTERS,
        hosts: ["a.example", "b.example"],
        hostsExclude: ["c.example"],
      }),
    ).toBe(2)
  })

  it("an analytics country or city exclude counts as active", () => {
    expect(hasActiveAnalyticsFilters({ ...EMPTY_FILTERS, countryCodesExclude: ["NO"] })).toBe(true)
    expect(
      countActiveAnalyticsFilters({
        ...EMPTY_FILTERS,
        countryCodesExclude: ["NO"],
        citiesExclude: ["Oslo"],
      }),
    ).toBe(2)
  })

  it.each([{ countryCodesExclude: ["NO"] }, { citiesExclude: ["Oslo"] }])(
    "counts an analytics exclude list alone: %o",
    (excludeList) => {
      expect(countActiveAnalyticsFilters({ ...EMPTY_FILTERS, ...excludeList })).toBe(1)
    },
  )

  it("counts each error log exclude list as one group", () => {
    expect(
      countActiveErrorLogFilters({
        ...EMPTY_ERROR_LOG_FILTERS,
        problemsExclude: ["k"],
        connectionsExclude: [7],
      }),
    ).toBe(2)
  })

  it.each([
    { problemsExclude: ["k"] },
    { methodsExclude: ["GET"] },
    { httpVersionsExclude: ["HTTP/1.1"] },
    { connectionsExclude: [7] },
    { countryCodesExclude: ["NO"] },
    { citiesExclude: ["Oslo"] },
  ])("counts an error log exclude list alone: %o", (excludeList) => {
    expect(countActiveErrorLogFilters({ ...EMPTY_ERROR_LOG_FILTERS, ...excludeList })).toBe(1)
  })
})
