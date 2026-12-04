import { describe, expect, it } from "vite-plus/test"
import { ERROR_TIMELINE_CONFIG } from "@/components/error-logs/timeline-config"
import type { AccessLogTimeline, ErrorLogTimeline } from "@/lib/api"
import { ACCESS_TIMELINE_CONFIG, markerBucket, zoomEnd } from "./log-timeline"

const at = (time: string) => Date.parse(`2026-11-30T${time}Z`)

describe("zoomEnd", () => {
  const bars = new Set([at("11:00:00"), at("12:00:00"), at("13:00:00")])

  it("stops the moment before the next bar", () => {
    expect(zoomEnd(at("12:00:00"), at("13:00:00"), at("23:59:59.999"), bars)).toBe(
      at("12:59:59.999"),
    )
  })

  it("keeps a range end that cuts the last bar short", () => {
    expect(zoomEnd(at("13:00:00"), at("13:30:00"), at("13:30:00"), bars)).toBe(at("13:30:00"))
  })

  it("keeps a range end that a bar starts on, so lines at that instant stay", () => {
    expect(zoomEnd(at("12:00:00"), at("13:00:00"), at("13:00:00"), bars)).toBe(at("13:00:00"))
  })

  it("never runs past the range's end", () => {
    expect(zoomEnd(at("12:00:00"), at("14:00:00"), at("13:59:59.999"), bars)).toBe(
      at("13:59:59.999"),
    )
  })

  it("gives a zoom to the range's last instant a millisecond", () => {
    expect(zoomEnd(at("13:00:00"), at("13:00:00"), at("13:00:00"), bars)).toBe(at("13:00:00.001"))
  })

  it("has no end for a selection that would end before it starts", () => {
    expect(zoomEnd(at("13:00:00"), at("13:00:00"), at("12:59:59"), bars)).toBeNull()
  })
})

describe("ERROR_TIMELINE_CONFIG.toRows", () => {
  it("maps each bucket to a row with its total and level counts", () => {
    const bucket = {
      timestamp: "2026-11-30T12:00:00+00:00",
      total: 9,
      emerg: 0,
      alert: 1,
      crit: 0,
      error: 5,
      warn: 2,
      notice: 0,
      info: 1,
      debug: 0,
    }
    const data: ErrorLogTimeline = {
      granularity: "hourly",
      startDate: "2026-11-30T12:00:00+00:00",
      endDate: "2026-11-30T12:59:59+00:00",
      buckets: [bucket],
      markers: [],
    }
    expect(ERROR_TIMELINE_CONFIG.toRows(data)).toEqual([bucket])
  })
})

describe("ACCESS_TIMELINE_CONFIG.toRows", () => {
  it("takes the total from totalRequests and puts what no class holds in statusOther", () => {
    const data: AccessLogTimeline = {
      granularity: "hourly",
      startDate: "2026-11-30T12:00:00+00:00",
      endDate: "2026-11-30T12:59:59+00:00",
      buckets: [
        {
          timestamp: "2026-11-30T12:00:00+00:00",
          totalRequests: 20,
          status2xx: 10,
          status3xx: 2,
          status4xx: 3,
          status5xx: 1,
        },
      ],
    }
    expect(ACCESS_TIMELINE_CONFIG.toRows(data)).toEqual([
      {
        timestamp: "2026-11-30T12:00:00+00:00",
        total: 20,
        status2xx: 10,
        status3xx: 2,
        status4xx: 3,
        status5xx: 1,
        statusOther: 4,
      },
    ])
  })
})

describe("markerBucket", () => {
  const buckets = [
    "2026-11-30T11:00:00+00:00",
    "2026-11-30T12:00:00+00:00",
    "2026-11-30T13:00:00+00:00",
  ]
  const start = at("11:00:00")
  const end = at("13:59:59.999")

  it("gives the holding bucket's own timestamp string, unchanged", () => {
    expect(
      markerBucket({ timestamp: "2026-11-30T12:34:56Z", label: "New" }, buckets, start, end),
    ).toBe("2026-11-30T12:00:00+00:00")
  })

  it("maps a marker on a bucket start to that bucket", () => {
    expect(
      markerBucket({ timestamp: "2026-11-30T13:00:00+00:00", label: "New" }, buckets, start, end),
    ).toBe("2026-11-30T13:00:00+00:00")
  })

  it("has no bucket for a marker outside the range", () => {
    expect(
      markerBucket({ timestamp: "2026-11-30T10:59:59Z", label: "New" }, buckets, start, end),
    ).toBeNull()
    expect(
      markerBucket({ timestamp: "2026-11-30T14:00:00Z", label: "New" }, buckets, start, end),
    ).toBeNull()
  })
})
