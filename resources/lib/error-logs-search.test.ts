import { defaultParseSearch, defaultStringifySearch } from "@tanstack/react-router"
import { describe, expect, it } from "vite-plus/test"

import {
  EMPTY_ERROR_LOG_FILTERS,
  ERROR_LOGS_RESET_ON_CHANGE,
  LINE_SORTS,
  connectionFilterHint,
  decodeErrorLogsSearch,
  encodeErrorLogFilters,
  errorLogsSearchSchema,
  isValidConnectionFilter,
  normalizeConnectionInput,
  parseConnectionInput,
  problemRecordKey,
  stripLinesFilterOverlap,
  switchTab,
  tabParams,
  type ErrorLogFilterState,
} from "./error-logs-search"
import { LINE_SORT_COLUMNS } from "@/lib/api"

function parseUrl(query: string) {
  return errorLogsSearchSchema.parse(defaultParseSearch(query))
}

const FILTERS: ErrorLogFilterState = {
  search: "upstream timed out",
  levels: ["error", "warn"],
  levelsExclude: ["debug"],
  logFormats: ["nginx", "caddy-json"],
  logFormatsExclude: ["traefik-json"],
  contexts: ["tls.obtain"],
  contextsExclude: ["ngx.timer"],
  methods: ["GET", "POST"],
  methodsExclude: ["DELETE"],
  httpVersions: ["HTTP/2.0"],
  httpVersionsExclude: ["HTTP/1.0"],
  hosts: ["app.example.com"],
  hostsExclude: ["internal.example.com"],
  serverNames: ["app-block.example.com"],
  serverNamesExclude: ["default-block"],
  servers: ["edge 01"],
  serversExclude: ["edge 02"],
  ips: ["192.0.2.7"],
  ipsExclude: ["198.51.100.0/24"],
  countryCodes: ["NO"],
  countryCodesExclude: ["SE"],
  cities: ["Oslo"],
  citiesExclude: ["Bergen"],
  asns: [64496],
  asnsExclude: [64497],
  upstreams: ["http://203.0.113.5:8080"],
  upstreamsExclude: ["http://203.0.113.6:8080"],
  connections: [91402],
  connectionsExclude: [91403],
  problems: ["a1b2c3"],
  problemsExclude: ["d4e5f6"],
}

describe("error-logs search codec", () => {
  it("round-trips every filter through the URL", () => {
    const encoded = encodeErrorLogFilters(FILTERS)
    expect(encoded).toEqual({
      q: "upstream timed out",
      level: ["error", "warn"],
      levelx: ["debug"],
      logFormat: ["nginx", "caddy-json"],
      logFormatx: ["traefik-json"],
      context: ["tls.obtain"],
      contextx: ["ngx.timer"],
      method: ["GET", "POST"],
      methodx: ["DELETE"],
      httpVersion: ["HTTP/2.0"],
      httpVersionx: ["HTTP/1.0"],
      host: ["app.example.com"],
      hostx: ["internal.example.com"],
      serverName: ["app-block.example.com"],
      serverNamex: ["default-block"],
      server: ["edge 01"],
      serverx: ["edge 02"],
      ip: ["192.0.2.7"],
      ipx: ["198.51.100.0/24"],
      country: ["NO"],
      countryx: ["SE"],
      city: ["Oslo"],
      cityx: ["Bergen"],
      asn: [64496],
      asnx: [64497],
      upstream: ["http://203.0.113.5:8080"],
      upstreamx: ["http://203.0.113.6:8080"],
      connection: [91402],
      connectionx: [91403],
      problem: ["a1b2c3"],
      problemx: ["d4e5f6"],
    })
    expect(decodeErrorLogsSearch(parseUrl(defaultStringifySearch(encoded)))).toEqual(FILTERS)
  })

  it("parses and validates connection numbers with or without a leading asterisk", () => {
    expect(parseConnectionInput("91402")).toBe(91402)
    expect(parseConnectionInput(" *91402 ")).toBe(91402)
    expect(parseConnectionInput("0")).toBe(0)
    expect(parseConnectionInput("-5")).toBeNull()
    expect(parseConnectionInput("abc")).toBeNull()
    expect(isValidConnectionFilter("*42")).toBe(true)
    expect(isValidConnectionFilter("bad")).toBe(false)
    expect(connectionFilterHint("")).toBeNull()
    expect(connectionFilterHint("*42")).toBeNull()
    expect(connectionFilterHint("bad")).toContain("91402")
  })

  it("round-trips the exclude keys", () => {
    const search = {
      problemx: ["a".repeat(32)],
      methodx: ["GET"],
      httpVersionx: ["HTTP/1.1"],
      connectionx: [91402],
      countryx: ["NO"],
      cityx: ["Oslo"],
    }
    expect(
      encodeErrorLogFilters(decodeErrorLogsSearch(errorLogsSearchSchema.parse(search))),
    ).toMatchObject(search)
  })

  it("keeps a valid connectionx number and drops an out-of-range one", () => {
    expect(errorLogsSearchSchema.parse({ connectionx: [91402] }).connectionx).toEqual([91402])
    expect(errorLogsSearchSchema.parse({ connectionx: [-1] }).connectionx).toBeUndefined()
  })

  it("folds spellings of one connection number", () => {
    expect(normalizeConnectionInput("*91402")).toBe("91402")
    expect(normalizeConnectionInput("091402")).toBe("91402")
    expect(normalizeConnectionInput(" bad ")).toBe("bad")
  })

  it("writes nothing for empty filters", () => {
    const encoded = encodeErrorLogFilters(EMPTY_ERROR_LOG_FILTERS)
    expect(Object.values(encoded).every((value) => value === undefined)).toBe(true)
    expect(decodeErrorLogsSearch({})).toEqual(EMPTY_ERROR_LOG_FILTERS)
  })
})

describe("stripLinesFilterOverlap", () => {
  it("clears the picked values from the exclude keys", () => {
    const key = "a".repeat(32)
    expect(
      stripLinesFilterOverlap(
        { problemx: [key, "b".repeat(32)], hostx: ["a.example"] },
        { problem: [key], host: ["a.example"] },
      ),
    ).toEqual({ problemx: ["b".repeat(32)], hostx: undefined, upstreamx: undefined })
  })

  it("keeps an excluded upstream the link did not pick", () => {
    expect(
      stripLinesFilterOverlap(
        { upstreamx: ["192.0.2.10:8080", "192.0.2.11:8080"], hostx: ["a.example"] },
        { upstream: ["192.0.2.10:8080"] },
      ),
    ).toEqual({ problemx: undefined, hostx: ["a.example"], upstreamx: ["192.0.2.11:8080"] })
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
      "method",
      "url",
      "host",
      "client_ip",
      "upstream",
      "server",
    ])
  })
})
