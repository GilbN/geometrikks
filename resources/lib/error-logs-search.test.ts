import { defaultParseSearch, defaultStringifySearch } from "@tanstack/react-router"
import { describe, expect, it } from "vite-plus/test"

import {
  EMPTY_ERROR_LOG_FILTERS,
  ERROR_LOGS_RESET_ON_CHANGE,
  LINE_SORTS,
  decodeErrorLogsSearch,
  encodeErrorLogFilters,
  errorLogsSearchSchema,
  problemOptionsEnabled,
  problemRecordKey,
  switchTab,
  tabParams,
  type ErrorLogFilterState,
} from "./error-logs-search"
import { LINE_SORT_COLUMNS } from "@/lib/api"
import { refetchOptionsOnOpen } from "@/lib/options-state"

function parseUrl(query: string) {
  return errorLogsSearchSchema.parse(defaultParseSearch(query))
}

const FILTERS: ErrorLogFilterState = {
  search: "upstream timed out",
  levels: ["error", "warn"],
  hosts: ["app.example.com"],
  servers: ["edge 01"],
  ips: ["192.0.2.7"],
  ipsExclude: ["198.51.100.0/24"],
  upstreams: ["http://203.0.113.5:8080"],
  problems: ["a1b2c3"],
}

describe("error-logs search codec", () => {
  it("round-trips every filter through the URL", () => {
    const encoded = encodeErrorLogFilters(FILTERS)
    expect(encoded).toEqual({
      q: "upstream timed out",
      level: ["error", "warn"],
      host: ["app.example.com"],
      server: ["edge 01"],
      ip: ["192.0.2.7"],
      ipx: ["198.51.100.0/24"],
      upstream: ["http://203.0.113.5:8080"],
      problem: ["a1b2c3"],
    })
    expect(decodeErrorLogsSearch(parseUrl(defaultStringifySearch(encoded)))).toEqual(FILTERS)
  })

  it("writes nothing for empty filters", () => {
    const encoded = encodeErrorLogFilters(EMPTY_ERROR_LOG_FILTERS)
    expect(Object.values(encoded).every((value) => value === undefined)).toBe(true)
    expect(decodeErrorLogsSearch({})).toEqual(EMPTY_ERROR_LOG_FILTERS)
  })
})

describe("errorLogsSearchSchema", () => {
  it("reads an unknown tab as Problems", () => {
    expect(parseUrl("?tab=foo").tab).toBeUndefined()
    expect(parseUrl("?tab=lines").tab).toBe("lines")
  })

  it("keeps a problem key as a string record", () => {
    expect(parseUrl(defaultStringifySearch({ record: "9f2c41ab" })).record).toBe("9f2c41ab")
  })

  it("drops a mangled sort or page size instead of failing", () => {
    const parsed = parseUrl("?sort=bogus&pageSize=7&order=up")
    expect(parsed.sort).toBeUndefined()
    expect(parsed.pageSize).toBeUndefined()
    expect(parsed.order).toBeUndefined()
  })
})

describe("tabParams", () => {
  it("keeps a Lines page size and drops a Problems sort on Lines", () => {
    expect(tabParams({ tab: "lines", sort: "lines", pageSize: 1000 })).toEqual({
      sort: undefined,
      order: undefined,
      pageSize: 1000,
    })
  })

  it("drops a Lines page size on Problems", () => {
    expect(tabParams({ tab: undefined, pageSize: 1000 }).pageSize).toBeUndefined()
    expect(tabParams({ tab: "problems", pageSize: 1000 }).pageSize).toBeUndefined()
    expect(tabParams({ pageSize: 50 }).pageSize).toBe(50)
    expect(tabParams({ tab: "problems", pageSize: 50 }).pageSize).toBe(50)
  })

  it("keeps a Problems sort but never an order, which the Problems API lacks", () => {
    expect(tabParams({ sort: "lines", order: "asc" })).toEqual({
      sort: "lines",
      order: undefined,
      pageSize: undefined,
    })
    expect(tabParams({ tab: "problems", sort: "lastSeen", order: "desc" })).toEqual({
      sort: "lastSeen",
      order: undefined,
      pageSize: undefined,
    })
  })

  it("keeps a Lines sort with its order", () => {
    expect(tabParams({ tab: "lines", sort: "clientIp", order: "desc" })).toEqual({
      sort: "clientIp",
      order: "desc",
      pageSize: undefined,
    })
    expect(tabParams({ sort: "clientIp" }).sort).toBeUndefined()
    expect(tabParams({ tab: "problems", sort: "clientIp" }).sort).toBeUndefined()
  })
})

describe("ERROR_LOGS_RESET_ON_CHANGE", () => {
  it("sends a filter change back to the first page and closes the record, on either tab", () => {
    for (const tab of ["lines", undefined] as const) {
      const before = { tab, page: 3, record: 41, at: "2026-12-03T10:00:00Z", level: ["error"] }
      const after = { ...before, level: ["warn"], ...ERROR_LOGS_RESET_ON_CHANGE }
      expect(after).toEqual({
        tab,
        page: undefined,
        record: undefined,
        at: undefined,
        decision: undefined,
        decisionIp: undefined,
        level: ["warn"],
      })
    }
  })
})

describe("switchTab", () => {
  it("writes no tab for Problems", () => {
    expect(switchTab("problems").tab).toBeUndefined()
  })

  it("clears sort, order, page, page size and the record, and leaves filters alone", () => {
    const patch = switchTab("lines")
    expect(patch).toEqual({
      tab: "lines",
      sort: undefined,
      order: undefined,
      page: undefined,
      pageSize: undefined,
      record: undefined,
      at: undefined,
      decision: undefined,
      decisionIp: undefined,
    })
  })
})

describe("problemRecordKey", () => {
  it("reads the docked problem on the Problems tab", () => {
    expect(problemRecordKey({ record: "23842f7056146b4d0a3a6f05bdcf137d" })).toBe(
      "23842f7056146b4d0a3a6f05bdcf137d",
    )
  })

  it("reads nothing on the Lines tab, where the record is a line", () => {
    expect(problemRecordKey({ tab: "lines", record: 58 })).toBeNull()
  })

  it("reads nothing without a record", () => {
    expect(problemRecordKey({})).toBeNull()
  })
})

describe("LINE_SORT_COLUMNS", () => {
  it("names the API column for every Lines sort", () => {
    expect(LINE_SORTS.map((sort) => LINE_SORT_COLUMNS[sort])).toEqual([
      "timestamp",
      "level",
      "host",
      "client_ip",
      "upstream",
      "server",
    ])
  })
})

describe("problemOptionsEnabled", () => {
  it("loads the Problem options for a picker or for a problem filter in the URL", () => {
    expect(problemOptionsEnabled(false, EMPTY_ERROR_LOG_FILTERS)).toBe(false)
    expect(problemOptionsEnabled(true, EMPTY_ERROR_LOG_FILTERS)).toBe(true)
    expect(problemOptionsEnabled(false, { ...EMPTY_ERROR_LOG_FILTERS, problems: ["k1"] })).toBe(
      true,
    )
  })

  it("refetches stale options on the first open when the URL already loaded them", () => {
    const wanted = problemOptionsEnabled(false, { ...EMPTY_ERROR_LOG_FILTERS, problems: ["k1"] })
    expect(refetchOptionsOnOpen({ wanted, state: "ready", isStale: true, isFetching: false })).toBe(
      true,
    )
  })
})
