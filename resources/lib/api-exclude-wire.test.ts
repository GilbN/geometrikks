import { beforeEach, expect, it, vi } from "vite-plus/test"

const sdk = vi.hoisted(() => ({ geoLogs: vi.fn(), topUrls: vi.fn(), errorTimeline: vi.fn() }))
vi.mock("@/generated/api/sdk.gen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/generated/api/sdk.gen")>()),
  apiV1GeoEventsLogsGetGeoLogs: sdk.geoLogs,
  apiV1AnalyticsTopUrlsGetTopUrls: sdk.topUrls,
  apiV1ErrorLogsTimelineGetErrorLogTimeline: sdk.errorTimeline,
}))
import { EMPTY_FILTERS } from "./analytics-filters-context"
import {
  api,
  fetchAccessLogDebug,
  fetchAccessLogs,
  fetchErrorLogTimeline,
  fetchGeoJSON,
  fetchGeoLogs,
  fetchTopUrls,
} from "./api"
import { EMPTY_GEO_LOG_FILTERS } from "./geo-log-filters-context"

const window = { fromTimestamp: "2026-01-01T00:00:00Z", toTimestamp: "2026-01-02T00:00:00Z" }

const geoExcludes = {
  ...EMPTY_GEO_LOG_FILTERS,
  countryCodesExclude: ["NO"],
  citiesExclude: ["Oslo"],
  serversExclude: ["edge-1"],
}

beforeEach(() => {
  vi.restoreAllMocks()
  sdk.geoLogs.mockReset().mockResolvedValue({ data: {} })
  sdk.topUrls.mockReset().mockResolvedValue({ data: {} })
  sdk.errorTimeline.mockReset().mockResolvedValue({ data: {} })
})

it("fetchAccessLogs sends every access log exclude", async () => {
  const get = vi.spyOn(api, "get").mockResolvedValue({ data: {} })
  await fetchAccessLogs({
    ...window,
    methodNotIn: ["GET"],
    statusNotIn: [101, 0],
    logFormatNotIn: ["nginx"],
    countryCodeNotIn: ["NO"],
    cityNotIn: ["Oslo"],
  })
  const { params } = get.mock.calls[0][1] as { params: Record<string, unknown> }
  expect(params).toMatchObject({
    methodNotIn: ["GET"],
    statusNotIn: [101, 0],
    logFormatNotIn: ["nginx"],
    countryCodeNotIn: ["NO"],
    cityNotIn: ["Oslo"],
  })
})

it("fetchGeoLogs sends every geo exclude", async () => {
  await fetchGeoLogs({ ...window, ...geoExcludes })
  expect(sdk.geoLogs.mock.calls[0][0].query).toMatchObject({
    countryCodeNotIn: ["NO"],
    cityNotIn: ["Oslo"],
    serverNotIn: ["edge-1"],
  })
  await fetchGeoLogs({ ...window, ...EMPTY_GEO_LOG_FILTERS })
  const { query } = sdk.geoLogs.mock.calls[1][0]
  expect(query.countryCodeNotIn).toBeUndefined()
  expect(query.cityNotIn).toBeUndefined()
  expect(query.serverNotIn).toBeUndefined()
})

it("fetchGeoJSON sends every geo exclude", async () => {
  const get = vi.spyOn(api, "get").mockResolvedValue({ data: {} })
  await fetchGeoJSON({ ...window, ...geoExcludes })
  expect((get.mock.calls[0][1] as { params: Record<string, unknown> }).params).toMatchObject({
    countryCodeNotIn: ["NO"],
    cityNotIn: ["Oslo"],
    serverNotIn: ["edge-1"],
  })
  await fetchGeoJSON({ ...window, ...EMPTY_GEO_LOG_FILTERS })
  const { params } = get.mock.calls[1][1] as { params: Record<string, unknown> }
  expect(params.countryCodeNotIn).toBeUndefined()
  expect(params.cityNotIn).toBeUndefined()
  expect(params.serverNotIn).toBeUndefined()
})

it("the analytics fetchers send the country and city excludes", async () => {
  const range = { startDate: window.fromTimestamp, endDate: window.toTimestamp }
  await fetchTopUrls({
    ...range,
    ...EMPTY_FILTERS,
    countryCodesExclude: ["NO"],
    citiesExclude: ["Oslo"],
  })
  expect(sdk.topUrls.mock.calls[0][0].query).toMatchObject({
    countryCodeNotIn: ["NO"],
    cityNotIn: ["Oslo"],
  })
  await fetchTopUrls({ ...range, ...EMPTY_FILTERS })
  const { query } = sdk.topUrls.mock.calls[1][0]
  expect(query.countryCodeNotIn).toBeUndefined()
  expect(query.cityNotIn).toBeUndefined()
})

it("the error log fetchers send every error log exclude", async () => {
  const excludes = {
    problemKeyNotIn: ["a".repeat(32)],
    methodNotIn: ["GET"],
    httpVersionNotIn: ["HTTP/1.1"],
    connectionNotIn: [91402],
    countryCodeNotIn: ["NO"],
    cityNotIn: ["Oslo"],
  }
  await fetchErrorLogTimeline({ ...window, ...excludes })
  expect(sdk.errorTimeline.mock.calls[0][0].query).toMatchObject(excludes)
  await fetchErrorLogTimeline({ ...window })
  const { query } = sdk.errorTimeline.mock.calls[1][0]
  for (const key of Object.keys(excludes)) expect(query[key]).toBeUndefined()
})

it("fetchAccessLogDebug sends the country and city excludes", async () => {
  const get = vi.spyOn(api, "get").mockResolvedValue({ data: {} })
  await fetchAccessLogDebug({ ...window, countryCodeNotIn: ["NO"], cityNotIn: ["Oslo"] })
  expect((get.mock.calls[0][1] as { params: Record<string, unknown> }).params).toMatchObject({
    countryCodeNotIn: ["NO"],
    cityNotIn: ["Oslo"],
  })
  await fetchAccessLogDebug({ ...window })
  await fetchAccessLogDebug({ ...window, countryCodeNotIn: [], cityNotIn: [] })
  for (const call of get.mock.calls.slice(1)) {
    const { params } = call[1] as { params: Record<string, unknown> }
    expect(params.countryCodeNotIn).toBeUndefined()
    expect(params.cityNotIn).toBeUndefined()
  }
})
