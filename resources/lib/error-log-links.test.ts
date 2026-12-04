import { describe, expect, it } from "vite-plus/test"

import type { useRecordLink } from "@/hooks/use-record-link"

import { accessLogsSearchSchema } from "./access-logs-search"
import {
  accessLogsForStatusSearch,
  accessRecordSearch,
  crossRouteSearch,
  errorLineSearch,
  errorLinesSearch,
  errorProblemSearch,
  errorSourceLabel,
  errorSourceTone,
  shouldFetchErrorMatch,
  visibleErrorMatch,
} from "./error-log-links"
import { errorLogsSearchSchema } from "./error-logs-search"

const LINE_AT = "2026-12-04T10:15:30.123Z"

function survivesErrorLogsSchema(search: object) {
  const parsed = errorLogsSearchSchema.parse(search)
  expect(Object.keys(parsed).sort()).toEqual(Object.keys(search).sort())
  expect(parsed).toEqual(search)
}

function survivesAccessLogsSchema(search: object) {
  const parsed = accessLogsSearchSchema.parse(search)
  expect(Object.keys(parsed).sort()).toEqual(Object.keys(search).sort())
  expect(parsed).toEqual(search)
}

describe("errorLineSearch", () => {
  it("docks the line on the Lines tab", () => {
    const search = errorLineSearch({ id: 42, timestamp: LINE_AT })
    expect(search).toEqual({ tab: "lines", record: 42, at: LINE_AT })
    survivesErrorLogsSchema(search)
  })
})

describe("errorProblemSearch", () => {
  it("docks the problem on Problems, with no tab", () => {
    const search = errorProblemSearch("9f2c41ab")
    expect(search).toEqual({ record: "9f2c41ab" })
    survivesErrorLogsSchema(search)
  })

  it("adds a client IP filter when given one", () => {
    const search = errorProblemSearch("9f2c41ab", "192.0.2.7")
    expect(search).toEqual({ record: "9f2c41ab", ip: ["192.0.2.7"] })
    survivesErrorLogsSchema(search)
  })
})

describe("errorLinesSearch", () => {
  it("opens Lines with the problem and client filters", () => {
    const search = errorLinesSearch({ problem: "9f2c41ab", ip: "2001:db8::7" })
    expect(search).toEqual({ tab: "lines", problem: ["9f2c41ab"], ip: ["2001:db8::7"] })
    survivesErrorLogsSchema(search)
  })

  it("leaves out the filters it was not given", () => {
    const search = errorLinesSearch({ ip: "192.0.2.7" })
    expect(search).toEqual({ tab: "lines", ip: ["192.0.2.7"] })
    survivesErrorLogsSchema(search)
  })
})

describe("accessLogsForStatusSearch", () => {
  const match = {
    status: 502,
    count: 12,
    servers: ["edge 01", "nas.lan"],
    hosts: ["app.example.com"],
  }

  it("filters to the status, servers and hosts", () => {
    const search = accessLogsForStatusSearch(match)
    expect(search).toEqual({
      status: [502],
      server: ["edge 01", "nas.lan"],
      host: ["app.example.com"],
    })
    survivesAccessLogsSchema(search)
  })

  it("leaves the host out when a matched row has no stored host", () => {
    const search = accessLogsForStatusSearch({ ...match, hosts: null })
    expect(search).not.toHaveProperty("host")
    survivesAccessLogsSchema(search)
  })

  it("carries the client IP filter over", () => {
    const search = accessLogsForStatusSearch(match, ["192.0.2.7"])
    expect(search.ip).toEqual(["192.0.2.7"])
    survivesAccessLogsSchema(search)
  })

  it("omits empty lists", () => {
    const search = accessLogsForStatusSearch({ ...match, servers: [], hosts: [] }, [])
    expect(search).toEqual({ status: [502] })
    survivesAccessLogsSchema(search)
  })
})

describe("accessRecordSearch", () => {
  it("docks the access log line", () => {
    const search = accessRecordSearch({ id: 7, timestamp: LINE_AT })
    expect(search).toEqual({ record: 7, at: LINE_AT })
    survivesAccessLogsSchema(search)
  })
})

describe("crossRouteSearch", () => {
  it("closes the inspector and keeps every other key", () => {
    const search = { ...errorLineSearch({ id: 42, timestamp: LINE_AT }), inspect: "203.0.113.7" }
    const crossed = crossRouteSearch(search)
    expect(crossed.inspect).toBeUndefined()
    expect(crossed).toEqual({ tab: "lines", record: 42, at: LINE_AT, inspect: undefined })
  })

  it("adds no other keys to a search without inspect", () => {
    expect(crossRouteSearch(accessRecordSearch({ id: 7, timestamp: LINE_AT }))).toEqual({
      record: 7,
      at: LINE_AT,
      inspect: undefined,
    })
  })
})

describe("shouldFetchErrorMatch", () => {
  it("asks for a 4xx or 5xx row while error logs show", () => {
    expect(shouldFetchErrorMatch(400, true)).toBe(true)
    expect(shouldFetchErrorMatch(502, true)).toBe(true)
    expect(shouldFetchErrorMatch(599, true)).toBe(true)
  })

  it("skips every other status", () => {
    expect(shouldFetchErrorMatch(0, true)).toBe(false)
    expect(shouldFetchErrorMatch(200, true)).toBe(false)
    expect(shouldFetchErrorMatch(304, true)).toBe(false)
    expect(shouldFetchErrorMatch(399, true)).toBe(false)
    expect(shouldFetchErrorMatch(600, true)).toBe(false)
  })

  it("skips everything while error logs are hidden", () => {
    expect(shouldFetchErrorMatch(502, false)).toBe(false)
    expect(shouldFetchErrorMatch(404, false)).toBe(false)
  })
})

describe("visibleErrorMatch", () => {
  const match = { problemKey: "abc" }

  it("shows the match a successful request returned", () => {
    expect(visibleErrorMatch({ data: { match }, isError: false })).toBe(match)
  })

  it("hides a cached match once a refetch fails", () => {
    expect(visibleErrorMatch({ data: { match }, isError: true })).toBeNull()
  })

  it("shows the match again after a later refetch succeeds", () => {
    expect(visibleErrorMatch({ data: { match }, isError: true })).toBeNull()
    expect(visibleErrorMatch({ data: { match }, isError: false })).toBe(match)
  })

  it("shows nothing without a match or before the first answer", () => {
    expect(visibleErrorMatch({ data: { match: null }, isError: false })).toBeNull()
    expect(visibleErrorMatch({ data: undefined, isError: false })).toBeNull()
  })
})

describe("errorSourceTone", () => {
  const available = { available: true, reason: null }
  const missing = { available: false, reason: "missing" }

  it("is green while the file is available, on both surfaces", () => {
    expect(errorSourceTone(available, "board")).toBe("emerald")
    expect(errorSourceTone(available, "drawer")).toBe("emerald")
  })

  it("uses the access sources' tone for an unavailable file", () => {
    expect(errorSourceTone(missing, "board")).toBe("amber")
    expect(errorSourceTone(missing, "drawer")).toBe("red")
  })
})

describe("errorSourceLabel", () => {
  it("says a file is missing or unreadable plainly", () => {
    expect(errorSourceLabel({ available: false, reason: "missing" })).toBe("missing")
    expect(errorSourceLabel({ available: false, reason: "unreadable" })).toBe("not readable")
  })

  it("says paused ingestion waits for the database", () => {
    expect(errorSourceLabel({ available: false, reason: "paused" })).toBe(
      "waiting for the database",
    )
  })

  it("points a failure at the server log without saying ingestion stopped", () => {
    const label = errorSourceLabel({ available: false, reason: "failed" })
    expect(label).toBe("failed, see the server log")
    expect(label).not.toMatch(/stop/)
  })

  it("falls back to unavailable for a reason it does not know", () => {
    expect(errorSourceLabel({ available: false, reason: null })).toBe("unavailable")
    expect(errorSourceLabel({ available: false, reason: "other" })).toBe("unavailable")
  })

  it("reads available for an available file", () => {
    expect(errorSourceLabel({ available: true, reason: null })).toBe("available")
  })
})

// Compiled by `bun run typecheck`, never called: each route takes its own search.
export function openOnRouteTypes(open: ReturnType<typeof useRecordLink>["openOnRoute"]) {
  const errorSearch = errorLineSearch({ id: 1, timestamp: LINE_AT })
  const accessSearch = accessLogsForStatusSearch({
    status: 502,
    count: 1,
    servers: [],
    hosts: null,
  })
  open("/error-logs", errorSearch)
  open("/error-logs", errorProblemSearch("9f2c41ab", "192.0.2.7"))
  open("/error-logs", errorLinesSearch({ problem: "9f2c41ab" }))
  open("/access-logs", accessSearch)
  open("/access-logs", accessRecordSearch({ id: 7, timestamp: LINE_AT }))
  // @ts-expect-error Access Logs does not take an Error Logs search.
  open("/access-logs", errorSearch)
  // @ts-expect-error Error Logs does not take an Access Logs search.
  open("/error-logs", accessSearch)
  // @ts-expect-error Only the two log pages take a cross link.
  open("/geo-logs", {})

  const sharedAndStatus = { host: ["a.example"], status: [502] }
  // @ts-expect-error Error Logs has no status filter, so it would drop it.
  open("/error-logs", sharedAndStatus)
  const linesTabRecord = { tab: "lines" as const, record: 5 }
  // @ts-expect-error Access Logs has no tabs.
  open("/access-logs", linesTabRecord)
}
