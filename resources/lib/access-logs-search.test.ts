import { defaultParseSearch, defaultStringifySearch } from "@tanstack/react-router"
import { describe, expect, it } from "vite-plus/test"

import { EMPTY_ACCESS_LOG_FILTERS } from "./access-log-filters-context"
import {
  ACCESS_LOGS_RESET_ON_CHANGE,
  accessLogParams,
  accessLogsSearchSchema,
  decodeAccessLogsSearch,
  encodeAccessLogFilters,
} from "./access-logs-search"
import { quickStatus } from "./status-filters"
import { applyFilterUpdate } from "./url-filters"

function decodeUrl(query: string) {
  return decodeAccessLogsSearch(accessLogsSearchSchema.parse(defaultParseSearch(query)))
}

describe("access-logs search codec", () => {
  it("decodes repeated server params into the server filter", () => {
    expect(decodeUrl("?server=a&server=b").servers).toEqual(["a", "b"])
    expect(decodeUrl(defaultStringifySearch({ serverx: ["c"] })).serversExclude).toEqual(["c"])
  })

  it("ignores the retired hostname params", () => {
    expect(decodeUrl(defaultStringifySearch({ hostname: ["a"], hostnamex: ["b"] }))).toEqual(
      EMPTY_ACCESS_LOG_FILTERS,
    )
    expect(decodeUrl("?hostname=a&hostname=b&hostnamex=c&hostnamex=d")).toEqual(
      EMPTY_ACCESS_LOG_FILTERS,
    )
  })

  it("keeps host and hostx as the Host header filter", () => {
    const filters = decodeUrl(
      defaultStringifySearch({ host: ["example.com"], hostx: ["other.example"] }),
    )
    expect(filters.hosts).toEqual(["example.com"])
    expect(filters.hostsExclude).toEqual(["other.example"])
    expect(filters.servers).toEqual([])
  })

  it("round-trips server filters through the URL shape", () => {
    const filters = {
      ...EMPTY_ACCESS_LOG_FILTERS,
      servers: ["edge 01"],
      serversExclude: ["nas.lan"],
    }
    const encoded = encodeAccessLogFilters(filters)
    expect(encoded.server).toEqual(["edge 01"])
    expect(encoded.serverx).toEqual(["nas.lan"])
    expect(decodeAccessLogsSearch(encoded)).toEqual(filters)
  })

  it("round-trips ASN filters as numbers", () => {
    const filters = { ...EMPTY_ACCESS_LOG_FILTERS, asns: [13335], asnsExclude: [15169, 64512] }
    const encoded = encodeAccessLogFilters(filters)
    expect(encoded.asn).toEqual([13335])
    expect(encoded.asnx).toEqual([15169, 64512])
    expect(decodeUrl(defaultStringifySearch(encoded))).toEqual(filters)
  })

  it("drops a mangled ASN param instead of failing", () => {
    expect(decodeUrl("?asn=cloudflare").asns).toEqual([])
  })

  it("exclude keys round-trip", () => {
    const search = {
      methodx: ["GET"],
      statusx: [101, 0],
      logFormatx: ["nginx"],
      countryx: ["NO"],
      cityx: ["Oslo"],
    }
    const filters = decodeAccessLogsSearch(accessLogsSearchSchema.parse(search))
    expect(filters.statusCodesExclude).toEqual([101, 0])
    expect(encodeAccessLogFilters(filters)).toMatchObject(search)
  })

  it("the route schema keeps a value that is in both lists", () => {
    const search = accessLogsSearchSchema.parse({ status: [404], statusx: [404] })
    const filters = decodeAccessLogsSearch(search)
    expect(filters.statusCodes).toEqual([404])
    expect(filters.statusCodesExclude).toEqual([404])
  })

  it("a link without the new keys decodes to empty exclude lists", () => {
    expect(decodeAccessLogsSearch({}).methodsExclude).toEqual([])
  })

  it("status 0 survives both lists, though it is falsy", () => {
    const search = { status: [0], statusx: [0] }
    expect(
      encodeAccessLogFilters(decodeAccessLogsSearch(accessLogsSearchSchema.parse(search))),
    ).toMatchObject(search)
  })

  it("an exclude change resets the page", () => {
    const next = applyFilterUpdate(
      { page: 3 },
      (filters) => ({ ...filters, statusCodesExclude: [101] }),
      {
        decode: decodeAccessLogsSearch,
        encode: encodeAccessLogFilters,
        resetOnChange: ACCESS_LOGS_RESET_ON_CHANGE,
      },
    )
    expect(next.statusx).toEqual([101])
    expect(next.page).toBeUndefined()
  })
})

it("excludes codes within a class and replaces the class on an explicit include", () => {
  const filters = decodeAccessLogsSearch({ statusClass: 5, statusx: [503] })
  const params = accessLogParams(filters)
  expect(params.statusIn).toHaveLength(100)
  expect(params.statusIn?.at(-1)).toBe(599)
  expect(params.statusNotIn).toEqual([503])
  const search = encodeAccessLogFilters({ ...filters, statusCodes: [404] })
  expect(search.statusClass).toBeUndefined()
  expect(accessLogParams(decodeAccessLogsSearch(search)).statusIn).toEqual([404])
})

it("drops an invalid class and reversed window without losing other filters", () => {
  const search = accessLogsSearchSchema.parse({
    host: ["example.test"],
    statusClass: 6,
    logWindow: { from: "2026-01-02T00:00:00Z", to: "2026-01-01T00:00:00Z" },
  })
  expect(search.logWindow).toBeUndefined()
  expect(search.statusClass).toBeUndefined()
  expect(search.host).toEqual(["example.test"])
})

it("keeps compact class links and expands mixed selections only for the API", () => {
  const single = decodeUrl("?statusClass=5")
  expect(single.statusCodes).toEqual(["5xx"])
  expect(encodeAccessLogFilters(single)).toMatchObject({ statusClass: 5, status: undefined })
  const mixed = decodeUrl(
    defaultStringifySearch({ status: [0, 101, 404, "5xx", 522], statusx: ["3xx", 503] }),
  )
  expect(mixed.statusCodes).toEqual([0, 101, 404, "5xx"])
  expect(decodeUrl(defaultStringifySearch(encodeAccessLogFilters(mixed)))).toEqual(mixed)
  const params = accessLogParams(mixed)
  expect(params.statusIn).toHaveLength(103)
  expect(params.statusNotIn).toHaveLength(101)
  expect(params.statusNotIn).toEqual(expect.arrayContaining([300, 399, 503]))
})

it("keeps Listed and the linked window when a shortcut replaces custom statuses", () => {
  const logWindow = { from: "2026-01-01T00:00:00Z", to: "2026-01-02T00:00:00Z" }
  const search = { statusClass: 5, statusx: [503], listed: true, logWindow, page: 3, pageSize: 10 }
  expect(quickStatus(decodeAccessLogsSearch(search))).toBe("")
  const next = applyFilterUpdate(
    accessLogsSearchSchema.parse(search),
    (filters) => ({ ...filters, statusCodes: ["4xx" as const], statusCodesExclude: [] }),
    {
      decode: decodeAccessLogsSearch,
      encode: encodeAccessLogFilters,
      resetOnChange: ACCESS_LOGS_RESET_ON_CHANGE,
    },
  )
  expect(next).toMatchObject({
    statusClass: 4,
    statusx: undefined,
    listed: true,
    logWindow,
    page: undefined,
    pageSize: 10,
  })
})
