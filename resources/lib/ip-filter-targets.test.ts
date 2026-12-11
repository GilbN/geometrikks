import { describe, expect, it } from "vite-plus/test"
import { EMPTY_ACCESS_LOG_FILTERS } from "./access-log-filters-context"
import { EMPTY_FILTERS } from "./analytics-filters-context"
import { EMPTY_ERROR_LOG_FILTERS } from "./error-log-filters-context"
import { EMPTY_GEO_LOG_FILTERS } from "./geo-log-filters-context"
import {
  accessLogFilterTargets,
  analyticsFilterTargets,
  asnFilterTarget,
  errorLogFilterTargets,
  geoLogFilterTargets,
  hostFilterTarget,
  listFilterTarget,
  singleFilterTarget,
} from "./ip-filter-targets"

interface Filters {
  ips: string[]
  ipsExclude: string[]
  methods: string[]
}

function harness(initial: Partial<Filters> = {}) {
  let filters: Filters = { ips: [], ipsExclude: [], methods: [], ...initial }
  const target = (excludeKey: "ipsExclude" | null = "ipsExclude") =>
    listFilterTarget<Filters>({
      noun: "IP",
      value: "1.2.3.4",
      filters,
      setFilters: (updater) => {
        filters = updater(filters)
      },
      includeKey: "ips",
      excludeKey,
    })
  return { target, current: () => filters }
}

describe("listFilterTarget", () => {
  it("reports which list holds the value", () => {
    expect(harness().target().state).toBeNull()
    expect(harness({ ips: ["1.2.3.4"] }).target().state).toBe("include")
    expect(harness({ ipsExclude: ["1.2.3.4"] }).target().state).toBe("exclude")
  })

  it("include adds the value and drops it from the exclude list", () => {
    const h = harness({ ips: ["5.6.7.8"], ipsExclude: ["1.2.3.4", "9.9.9.9"] })
    h.target().include?.()
    expect(h.current().ips).toEqual(["5.6.7.8", "1.2.3.4"])
    expect(h.current().ipsExclude).toEqual(["9.9.9.9"])
  })

  it("exclude adds the value and drops it from the include list", () => {
    const h = harness({ ips: ["1.2.3.4"] })
    h.target().exclude?.()
    expect(h.current().ips).toEqual([])
    expect(h.current().ipsExclude).toEqual(["1.2.3.4"])
  })

  it("include never duplicates a value already in the list", () => {
    const h = harness({ ips: ["1.2.3.4"] })
    h.target().include?.()
    expect(h.current().ips).toEqual(["1.2.3.4"])
  })

  it("remove takes the value out of both lists and leaves other filters alone", () => {
    const h = harness({ ips: ["1.2.3.4", "5.6.7.8"], methods: ["GET"] })
    h.target().remove()
    expect(h.current()).toEqual({ ips: ["5.6.7.8"], ipsExclude: [], methods: ["GET"] })
  })

  it("has no exclude action when the page has no exclude list", () => {
    expect(harness().target(null).exclude).toBeUndefined()
  })
})

describe("singleFilterTarget", () => {
  it("sets and clears the single value", () => {
    let current: string | undefined
    const make = () =>
      singleFilterTarget({
        noun: "IP",
        value: "1.2.3.4",
        current,
        setValue: (next) => (current = next),
      })
    expect(make().state).toBeNull()
    expect(make().exclude).toBeUndefined()
    make().include?.()
    expect(current).toBe("1.2.3.4")
    expect(make().state).toBe("include")
    make().remove()
    expect(current).toBeUndefined()
  })
})

describe("page filter targets", () => {
  it("offers the row's host, server and country on Access Logs", () => {
    let filters = { ...EMPTY_ACCESS_LOG_FILTERS, countryCodes: ["BE"] }
    const targets = accessLogFilterTargets(filters, (updater) => {
      filters = updater(filters)
    })({
      ip: "1.2.3.4",
      host: "example.com",
      server: null,
      countryCode: "BE",
      countryName: "Belgium",
    })
    expect(targets.map((target) => [target.noun, target.value, target.state])).toEqual([
      ["IP", "1.2.3.4", null],
      ["host", "example.com", null],
      ["country", "Belgium", "include"],
    ])
    const country = targets[2]
    country.exclude!()
    expect(filters.countryCodes).toEqual([])
    expect(filters.countryCodesExclude).toEqual(["BE"])
    country.remove()
    expect(filters.countryCodesExclude).toEqual([])
  })

  it("filters and excludes the row's ASN on Access Logs as a number", () => {
    let filters = { ...EMPTY_ACCESS_LOG_FILTERS, asnsExclude: [13335] }
    const asn = accessLogFilterTargets(filters, (updater) => {
      filters = updater(filters)
    })({ ip: "1.2.3.4", asn: 13335 }).find((target) => target.noun === "ASN")
    expect(asn?.value).toBe("AS13335")
    expect(asn?.state).toBe("exclude")
    asn?.include?.()
    expect(filters.asns).toEqual([13335])
    expect(filters.asnsExclude).toEqual([])
  })

  it("filters and excludes the row's ASN on Analytics", () => {
    let filters = EMPTY_FILTERS
    const asn = analyticsFilterTargets(filters, (updater) => {
      filters = updater(filters)
    })({ ip: "1.2.3.4", asn: 13335 }).find((target) => target.noun === "ASN")
    asn?.exclude?.()
    expect(filters.asnsExclude).toEqual([13335])
  })

  it("builds an ASN target for an ASN row without an IP", () => {
    let filters = { ...EMPTY_FILTERS, asns: [13335] }
    const target = asnFilterTarget(13335, filters, (updater) => {
      filters = updater(filters)
    })
    expect([target.noun, target.value, target.state]).toEqual(["ASN", "AS13335", "include"])
    target.remove()
    expect(filters.asns).toEqual([])
  })

  it("builds a host target that moves the host between the lists", () => {
    let filters = { ...EMPTY_FILTERS, hosts: ["b.example"], hostsExclude: ["a.example"] }
    const setFilters = (updater: (prev: typeof filters) => typeof filters) => {
      filters = updater(filters)
    }
    const fresh = hostFilterTarget("a.example", EMPTY_FILTERS, setFilters)
    expect([fresh.noun, fresh.value, fresh.state]).toEqual(["host", "a.example", null])
    expect(hostFilterTarget("a.example", filters, setFilters).state).toBe("exclude")

    hostFilterTarget("a.example", filters, setFilters).include?.()
    expect(filters.hosts).toEqual(["b.example", "a.example"])
    expect(filters.hostsExclude).toEqual([])

    hostFilterTarget("a.example", filters, setFilters).exclude?.()
    expect(filters.hosts).toEqual(["b.example"])
    expect(filters.hostsExclude).toEqual(["a.example"])

    hostFilterTarget("a.example", filters, setFilters).remove()
    expect(filters.hosts).toEqual(["b.example"])
    expect(filters.hostsExclude).toEqual([])
  })

  it("filters and excludes the row's ASN on Geo Logs as a number", () => {
    let filters = { ...EMPTY_GEO_LOG_FILTERS, asns: [64500] }
    const asn = geoLogFilterTargets(filters, (updater) => {
      filters = updater(filters)
    })({ ip: "1.2.3.4", asn: 13335 }).find((target) => target.noun === "ASN")
    expect(asn?.value).toBe("AS13335")
    asn?.exclude?.()
    expect(filters.asns).toEqual([64500])
    expect(filters.asnsExclude).toEqual([13335])
  })

  it("excludes the row's country on Geo Logs", () => {
    let filters = { ...EMPTY_GEO_LOG_FILTERS, countryCodes: ["BE"] }
    const country = geoLogFilterTargets(filters, (updater) => {
      filters = updater(filters)
    })({ ip: "192.0.2.1", countryCode: "BE", countryName: "Belgium" }).find(
      (target) => target.noun === "country",
    )
    expect(country?.state).toBe("include")
    country?.exclude?.()
    expect(filters.countryCodes).toEqual([])
    expect(filters.countryCodesExclude).toEqual(["BE"])
  })

  it("excludes the row's country on Analytics", () => {
    let filters = { ...EMPTY_FILTERS, countryCodes: ["BE"] }
    const country = analyticsFilterTargets(filters, (updater) => {
      filters = updater(filters)
    })({ ip: "192.0.2.1", countryCode: "BE", countryName: "Belgium" }).find(
      (target) => target.noun === "country",
    )
    expect(country?.state).toBe("include")
    country?.exclude?.()
    expect(filters.countryCodes).toEqual([])
    expect(filters.countryCodesExclude).toEqual(["BE"])
  })

  it("excludes the row's country on Error Logs", () => {
    let filters = { ...EMPTY_ERROR_LOG_FILTERS, countryCodes: ["BE"] }
    const country = errorLogFilterTargets(filters, (updater) => {
      filters = updater(filters)
    })({ ip: "192.0.2.1", countryCode: "BE", countryName: "Belgium" }).find(
      (target) => target.noun === "country",
    )
    expect(country?.state).toBe("include")
    country?.exclude?.()
    expect(filters.countryCodes).toEqual([])
    expect(filters.countryCodesExclude).toEqual(["BE"])
  })

  it("skips country and ASN when the row has none", () => {
    const targets = geoLogFilterTargets(EMPTY_GEO_LOG_FILTERS, () => {})({ ip: "1.2.3.4" })
    expect(targets.map((target) => target.noun)).toEqual(["IP"])
  })

  it("builds include/exclude targets for Error Logs rows", () => {
    let filters = { ...EMPTY_ERROR_LOG_FILTERS, hosts: ["app.example.com"], asns: [64496] }
    const setFilters = (updater: (prev: typeof filters) => typeof filters) => {
      filters = updater(filters)
    }
    const targets = errorLogFilterTargets(
      filters,
      setFilters,
    )({
      ip: "198.51.100.23",
      host: "app.example.com",
      server: "edge",
      countryCode: "NO",
      countryName: "Norway",
      asn: 64496,
    })
    expect(targets.map((target) => [target.noun, target.state])).toEqual([
      ["IP", null],
      ["host", "include"],
      ["server", null],
      ["country", null],
      ["ASN", "include"],
    ])
    targets.find((target) => target.noun === "host")?.exclude?.()
    expect(filters.hosts).toEqual([])
    expect(filters.hostsExclude).toEqual(["app.example.com"])
    targets.find((target) => target.noun === "country")?.include?.()
    expect(filters.countryCodes).toEqual(["NO"])
  })
})
