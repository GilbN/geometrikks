import { describe, expect, it } from "vite-plus/test"

import { decodeAnalyticsSearch, encodeAnalyticsFilters } from "./analytics-search"

describe("analytics search codec", () => {
  it("round-trips every key", () => {
    const search = {
      country: ["SE"],
      countryx: ["NO"],
      city: ["Stockholm"],
      cityx: ["Oslo"],
      ip: ["203.0.113.7"],
      ipx: ["198.51.100.0/24"],
      host: ["a.example"],
      hostx: ["b.example"],
      asn: [64496],
      asnx: [64497],
    }
    expect(encodeAnalyticsFilters(decodeAnalyticsSearch(search))).toEqual(search)
  })

  it("decodes an empty search to empty lists and encodes it to no keys", () => {
    const filters = decodeAnalyticsSearch({})
    expect(filters.countryCodesExclude).toEqual([])
    expect(filters.citiesExclude).toEqual([])
    expect(
      Object.values(encodeAnalyticsFilters(filters)).every((value) => value === undefined),
    ).toBe(true)
  })
})
