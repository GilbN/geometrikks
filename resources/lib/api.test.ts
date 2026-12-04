import { afterEach, describe, expect, it, vi } from "vite-plus/test"
import { client } from "@/generated/api/client.gen"
import axios from "axios"
import {
  api,
  deleteServerLocation,
  fetchHealth,
  fetchHealthWithin,
  fetchCrowdsecAlertScenarios,
  fetchCrowdsecAlerts,
  fetchErrorLogLines,
  fetchAccessErrorMatch,
  fetchErrorLogRecord,
} from "./api"

afterEach(() => vi.restoreAllMocks())

function sentParams(get: ReturnType<typeof vi.spyOn>, call: number): Record<string, unknown> {
  const config = get.mock.calls[call][1] as { params: Record<string, unknown> }
  return config.params
}

describe("fetchCrowdsecAlerts", () => {
  it("sends hasActiveDecision as given: true, false, or not at all", async () => {
    const get = vi.spyOn(api, "get").mockResolvedValue({ data: { alerts: [], nextCursor: null } })
    await fetchCrowdsecAlerts({ hasActiveDecision: true })
    await fetchCrowdsecAlerts({ hasActiveDecision: false })
    await fetchCrowdsecAlerts({})
    expect(sentParams(get, 0).hasActiveDecision).toBe(true)
    expect(sentParams(get, 1).hasActiveDecision).toBe(false)
    expect(sentParams(get, 2).hasActiveDecision).toBeUndefined()
  })

  it("only sends a kind when one is chosen", async () => {
    const get = vi.spyOn(api, "get").mockResolvedValue({ data: { alerts: [], nextCursor: null } })
    await fetchCrowdsecAlerts({ kind: "bot-detection" })
    await fetchCrowdsecAlerts({})
    expect(sentParams(get, 0).kind).toBe("bot-detection")
    expect(sentParams(get, 1).kind).toBeUndefined()
  })

  it("passes the cursor and scenarios through, and leaves them out when unset", async () => {
    const get = vi.spyOn(api, "get").mockResolvedValue({ data: { alerts: [], nextCursor: null } })
    const scenarios = ["crowdsecurity/ssh-bf", "crowdsecurity/http-probing"]
    await fetchCrowdsecAlerts({ before: "cursor-1", scenarios })
    await fetchCrowdsecAlerts({ scenarios: [] })
    expect(sentParams(get, 0)).toMatchObject({ before: "cursor-1", scenario: scenarios })
    expect(sentParams(get, 1).before).toBeUndefined()
    expect(sentParams(get, 1).scenario).toBeUndefined()
  })

  it("repeats the scenario key for each scenario", () => {
    const query = api.getUri({ url: "/crowdsec/alerts", params: { scenario: ["a/b", "c/d"] } })
    expect(query).toContain("scenario=a%2Fb&scenario=c%2Fd")
  })

  it("returns the page envelope", async () => {
    const page = { alerts: [], nextCursor: "next" }
    vi.spyOn(api, "get").mockResolvedValue({ data: page })
    await expect(fetchCrowdsecAlerts({})).resolves.toEqual(page)
  })
})

describe("fetchCrowdsecAlertScenarios", () => {
  it("asks for the window and kind, leaving an unset kind out", async () => {
    const get = vi.spyOn(api, "get").mockResolvedValue({ data: [] })
    await fetchCrowdsecAlertScenarios({ since: "24h", kind: "waf" })
    await fetchCrowdsecAlertScenarios({ since: "168h" })
    expect(get.mock.calls[0][0]).toBe("/crowdsec/alerts/scenarios")
    expect(sentParams(get, 0)).toEqual({ since: "24h", kind: "waf" })
    expect(sentParams(get, 1)).toEqual({ since: "168h", kind: undefined })
  })
})

describe("alert windows on the wire", () => {
  it("sends a window and leaves since out", async () => {
    const get = vi.spyOn(api, "get").mockResolvedValue({ data: { alerts: [], nextCursor: null } })
    await fetchCrowdsecAlerts({
      fromTimestamp: "2026-11-26T23:00:00.000Z",
      toTimestamp: "2026-11-27T23:00:00.000Z",
    })
    expect(sentParams(get, 0)).toMatchObject({
      fromTimestamp: "2026-11-26T23:00:00.000Z",
      toTimestamp: "2026-11-27T23:00:00.000Z",
    })
    expect(Object.keys(sentParams(get, 0) as object)).not.toContain("since")
  })

  it("sends no window keys for a since range", async () => {
    const get = vi.spyOn(api, "get").mockResolvedValue({ data: [] })
    await fetchCrowdsecAlertScenarios({ since: "24h" })
    const keys = Object.keys(sentParams(get, 0) as object)
    expect(keys).not.toContain("fromTimestamp")
    expect(keys).not.toContain("toTimestamp")
  })
})

describe("deleteServerLocation", () => {
  afterEach(() => {
    client.setConfig({ baseUrl: "" })
    vi.unstubAllGlobals()
  })

  it("encodes the server name as one path segment", async () => {
    client.setConfig({ baseUrl: "http://geometrikks.test" })
    const fetch = vi.fn(async (_request: Request) => new Response(null, { status: 204 }))
    vi.stubGlobal("fetch", fetch)
    await deleteServerLocation("edge 01")
    await deleteServerLocation("nas.lan")
    const sent = fetch.mock.calls.map(([request]) => [
      request.method,
      new URL(request.url).pathname,
    ])
    expect(sent).toEqual([
      ["DELETE", "/api/v1/geo-locations/server-locations/edge%2001"],
      ["DELETE", "/api/v1/geo-locations/server-locations/nas.lan"],
    ])
  })
})

describe("fetchHealth", () => {
  it("sends no request config, so a TanStack query context cannot reach axios", async () => {
    const get = vi.spyOn(axios, "get").mockResolvedValue({ data: { status: "healthy" } })
    await (fetchHealth as (context: unknown) => Promise<unknown>)({
      queryKey: ["health"],
      signal: new AbortController().signal,
    })
    expect(get).toHaveBeenCalledExactlyOnceWith("/health")
  })
})

describe("fetchHealthWithin", () => {
  it("sends the timeout to axios", async () => {
    const get = vi.spyOn(axios, "get").mockResolvedValue({ data: { status: "healthy" } })
    await fetchHealthWithin(3000)
    expect(get).toHaveBeenCalledExactlyOnceWith("/health", { timeout: 3000 })
  })
})

describe("error log lines on the wire", () => {
  afterEach(() => {
    client.setConfig({ baseUrl: "" })
    vi.unstubAllGlobals()
  })

  function stubFetch(body: unknown) {
    client.setConfig({ baseUrl: "http://geometrikks.test" })
    const fetch = vi.fn(
      async (_request: Request) =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    )
    vi.stubGlobal("fetch", fetch)
    return fetch
  }

  it("sends the page and sort, and keeps the window and filters it sent", async () => {
    const fetch = stubFetch({ items: [], total: 0, limit: 50, offset: 0 })
    const page = await fetchErrorLogLines({
      fromTimestamp: "2026-12-01T00:00:00.000Z",
      toTimestamp: "2026-12-02T00:00:00.000Z",
      problemKeyIn: ["abc"],
      levelIn: [],
      currentPage: 2,
      pageSize: 100,
      orderBy: "client_ip",
      sortOrder: "asc",
    })
    const url = new URL(fetch.mock.calls[0][0].url)
    expect(url.pathname).toBe("/api/v1/error-logs")
    expect(url.searchParams.get("orderBy")).toBe("client_ip")
    expect(url.searchParams.get("sortOrder")).toBe("asc")
    expect(url.searchParams.get("currentPage")).toBe("2")
    expect(url.searchParams.get("pageSize")).toBe("100")
    expect(url.searchParams.getAll("problemKeyIn")).toEqual(["abc"])
    expect(url.searchParams.has("levelIn")).toBe(false)
    expect(page.sent).toEqual({
      fromTimestamp: "2026-12-01T00:00:00.000Z",
      toTimestamp: "2026-12-02T00:00:00.000Z",
      problemKeyIn: ["abc"],
      levelIn: [],
    })
  })

  it("asks for a line by id and time, counting its problem over the range", async () => {
    const fetch = stubFetch({ line: {}, problem: {}, accessMatch: null })
    const record = await fetchErrorLogRecord(
      { id: 42, at: "2026-12-01T10:00:00Z" },
      {
        range: "7d",
        fromTimestamp: "2026-11-24T10:00:00.000Z",
        toTimestamp: "2026-12-01T10:00:00.000Z",
      },
    )
    // The dock names the range the count is for, which can lag the picker while a new one loads.
    expect(record.countedRange).toBe("7d")
    const url = new URL(fetch.mock.calls[0][0].url)
    expect(url.pathname).toBe("/api/v1/error-logs/42")
    expect(Object.fromEntries(url.searchParams)).toEqual({
      at: "2026-12-01T10:00:00Z",
      fromTimestamp: "2026-11-24T10:00:00.000Z",
      toTimestamp: "2026-12-01T10:00:00.000Z",
    })
  })

  it("asks for the problem count without muted IPs only when told to", async () => {
    const fetch = stubFetch({ match: null })
    const window = {
      fromTimestamp: "2026-11-24T10:00:00.000Z",
      toTimestamp: "2026-12-01T10:00:00.000Z",
    }
    await fetchAccessErrorMatch(
      { id: 7, at: "2026-12-01T10:00:00Z" },
      { ...window, excludeMutedIps: true },
    )
    await fetchAccessErrorMatch(
      { id: 7, at: "2026-12-01T10:00:00Z" },
      { ...window, excludeMutedIps: false },
    )
    await fetchErrorLogRecord(
      { id: 42, at: "2026-12-01T10:00:00Z" },
      { range: "7d", ...window, excludeMutedIps: true },
    )
    const sent = fetch.mock.calls.map((call) =>
      new URL(call[0].url).searchParams.get("excludeMutedIps"),
    )
    expect(sent).toEqual(["true", null, "true"])
  })

  it("asks for an access row's error line by id and time, counting over the range", async () => {
    const fetch = stubFetch({ match: null })
    const response = await fetchAccessErrorMatch(
      { id: 7, at: "2026-12-01T10:00:00Z" },
      {
        fromTimestamp: "2026-11-24T10:00:00.000Z",
        toTimestamp: "2026-12-01T10:00:00.000Z",
      },
    )
    expect(response).toEqual({ match: null })
    const url = new URL(fetch.mock.calls[0][0].url)
    expect(url.pathname).toBe("/api/v1/access-logs/7/error-match")
    expect(Object.fromEntries(url.searchParams)).toEqual({
      at: "2026-12-01T10:00:00Z",
      fromTimestamp: "2026-11-24T10:00:00.000Z",
      toTimestamp: "2026-12-01T10:00:00.000Z",
    })
  })
})
