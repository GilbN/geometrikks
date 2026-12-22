import { expect, it } from "vite-plus/test"
import { plotSeries, previewParams, requestSearch, responseMix } from "./traffic-series"
import { decodeAnalyticsSearch } from "@/lib/analytics-search"
import { bucketInterval, sourceInterval } from "../analytics/traffic-series"

it("previews the UTC hours grouped into a Kolkata day", () => {
  const covered = sourceInterval(
    Date.parse("2026-10-14T00:00:00+05:30"),
    Date.parse("2026-10-15T00:00:00+05:30"),
    true,
  )
  expect(previewParams(requestSearch({ ...covered, slowest: true }))).toMatchObject({
    fromTimestamp: "2026-10-13T19:00:00.000Z",
    toTimestamp: "2026-10-14T18:59:59.999999Z",
    sortField: "requestTime",
    sortOrder: "desc",
  })
})

it("hides statuses 0 and 101 by default only in Slowest requests", () => {
  const interval = { start: 0, end: 3_600_000 }
  const slowest = { ...interval, slowest: true }
  expect(previewParams(requestSearch(slowest)).statusNotIn).toEqual([0, 101])
  expect(
    previewParams(requestSearch({ ...slowest, includeAllStatuses: true })).statusNotIn,
  ).toBeUndefined()
  expect(previewParams(requestSearch(interval)).statusNotIn).toBeUndefined()
  expect(previewParams(requestSearch({ ...interval, status: 5 })).statusNotIn).toBeUndefined()
})

it("keeps requests outside the four named HTTP classes in Other", () => {
  const counts = { totalRequests: 8, status2xx: 4, status3xx: 1, status4xx: 1, status5xx: 0 }
  expect(responseMix(counts).at(-1)).toMatchObject({ label: "Other", count: 2 })
  expect(responseMix({ ...counts, totalRequests: 6 })).toHaveLength(4)
})

it("clips partial hours for inspection and leaves gaps in timing", () => {
  const series = {
    granularity: "hourly",
    startDate: "2026-03-12T10:30:00Z",
    endDate: "2026-03-12T12:30:00Z",
    data: [
      {
        timestamp: "2026-03-12T10:00:00Z",
        totalRequests: 3,
        totalBytesSent: 450,
        totalGeoEvents: 2,
        status2xx: 2,
        status3xx: 0,
        status4xx: 0,
        status5xx: 1,
        errorRate: 1 / 3,
        timedRequests: 1,
        avgRequestTime: 0.2,
        maxRequestTime: 0.2,
        p50RequestTime: 0.2,
        p95RequestTime: 0.2,
        p99RequestTime: 0.2,
      },
    ],
  }
  const now = Date.parse(series.endDate)
  const points = plotSeries(series, "status5xx", 0, "UTC", now)
  expect(points.map((p) => p.value)).toEqual([1, 0, 0])
  expect(points[0]).toMatchObject({
    clipped: true,
    start: Date.parse(series.startDate),
    end: Date.parse("2026-03-12T11:00:00Z"),
  })
  expect(points.at(-1)?.end).toBe(now)
  expect(plotSeries(series, "avgRequestTime", 0, "UTC", now).map((p) => p.value)).toEqual([
    0.2,
    null,
    null,
  ])
})

it("matches the end of a calendar preset on rollups and filtered charts", () => {
  const range = { startMs: 0, endMs: 3599999 }
  const point = bucketInterval([0], 0, "hourly", range, false, false)!
  expect(point.clipped).toBe(false)
  expect(requestSearch(point).logWindow.to).toBe("1970-01-01T00:59:59.999999Z")
  const filtered = bucketInterval([0], 0, "hourly", range, false, true)!
  expect(requestSearch(filtered).logWindow.to).toBe("1970-01-01T00:59:59.998999Z")
})

it("keeps the exact clipped interval and Analytics filters in the preview and list", () => {
  const point = bucketInterval([0], 0, "hourly", { startMs: 500, endMs: 3599876 }, false, true)!
  const search = requestSearch(
    { ...point, status: 5 },
    decodeAnalyticsSearch({
      country: ["NO"],
      hostx: ["cdn.example.test"],
      asn: [64496],
      ipx: ["192.0.2.0/24"],
      cityx: ["Oslo"],
    }),
  )
  const preview = previewParams(search)
  expect(search.logWindow).toEqual({
    from: "1970-01-01T00:00:00.500Z",
    to: "1970-01-01T00:59:59.875999Z",
  })
  expect(preview).toMatchObject({
    fromTimestamp: search.logWindow.from,
    toTimestamp: search.logWindow.to,
    countryCodeIn: ["NO"],
    hostNotIn: ["cdn.example.test"],
    asnIn: [64496],
    ipAddressNotIn: ["192.0.2.0/24"],
    cityNotIn: ["Oslo"],
  })
})
