import { describe, expect, it, vi } from "vite-plus/test"
import { ERROR_TIMELINE_CONFIG } from "@/components/error-logs/timeline-config"
import type { AccessLogTimeline, ErrorLogTimeline } from "@/lib/api"
import { formatTs } from "@/lib/datetime"
import {
  ACCESS_TIMELINE_CONFIG,
  fitLabel,
  MARKER_CHAR_PX,
  MARKER_LABEL_MAX,
  markerBucket,
  placeMarkers,
  summaryText,
  titleText,
  visibleKeys,
  zoomEnd,
} from "./log-timeline"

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

  it("never gives statusOther a negative count when the classes add up past the total", () => {
    const data: AccessLogTimeline = {
      granularity: "hourly",
      startDate: "2026-11-30T12:00:00+00:00",
      endDate: "2026-11-30T12:59:59+00:00",
      buckets: [
        {
          timestamp: "2026-11-30T12:00:00+00:00",
          totalRequests: 5,
          status2xx: 4,
          status3xx: 1,
          status4xx: 1,
          status5xx: 1,
        },
      ],
    }
    expect(ACCESS_TIMELINE_CONFIG.toRows(data)[0].statusOther).toBe(0)
  })
})

describe("titleText", () => {
  it("names requests per hour or per day on Access Logs", () => {
    expect(titleText(ACCESS_TIMELINE_CONFIG.unit, "hourly")).toBe("Requests per hour")
    expect(titleText(ACCESS_TIMELINE_CONFIG.unit, "daily")).toBe("Requests per day")
  })

  it("names lines per hour or per day on Error Logs", () => {
    expect(titleText(ERROR_TIMELINE_CONFIG.unit, "hourly")).toBe("Lines per hour")
    expect(titleText(ERROR_TIMELINE_CONFIG.unit, "daily")).toBe("Lines per day")
  })
})

const accessTotals = (counts: Partial<Record<string, number>> = {}) => ({
  total: 0,
  status2xx: 0,
  status3xx: 0,
  status4xx: 0,
  status5xx: 0,
  statusOther: 0,
  ...counts,
})

const errorTotals = (counts: Partial<Record<string, number>> = {}) => ({
  total: 0,
  emerg: 0,
  alert: 0,
  crit: 0,
  error: 0,
  warn: 0,
  notice: 0,
  info: 0,
  debug: 0,
  ...counts,
})

describe("visibleKeys", () => {
  it("shows 2xx to 5xx with zeros and hides Other on an empty Access Logs range", () => {
    expect(visibleKeys(accessTotals(), ACCESS_TIMELINE_CONFIG)).toEqual([
      "status2xx",
      "status3xx",
      "status4xx",
      "status5xx",
    ])
  })

  it("shows Other on Access Logs once it has a count, and hides classes without one", () => {
    expect(
      visibleKeys(accessTotals({ total: 7, status2xx: 5, statusOther: 2 }), ACCESS_TIMELINE_CONFIG),
    ).toEqual(["status2xx", "statusOther"])
  })

  it("shows error and warn only on an empty Error Logs range", () => {
    expect(visibleKeys(errorTotals(), ERROR_TIMELINE_CONFIG)).toEqual(["error", "warn"])
  })

  it("shows the Error Logs levels that have counts", () => {
    expect(visibleKeys(errorTotals({ total: 4, crit: 1, info: 3 }), ERROR_TIMELINE_CONFIG)).toEqual(
      ["crit", "info"],
    )
  })
})

describe("summaryText", () => {
  const rows = [
    { timestamp: "2026-11-29T00:00:00+00:00" },
    { timestamp: "2026-11-30T00:00:00+00:00" },
  ]

  it("names requests by status class on Access Logs", () => {
    expect(summaryText(ACCESS_TIMELINE_CONFIG, rows, "daily", [])).toMatch(
      /^Requests by status class, daily from /,
    )
  })

  it("names lines by level on Error Logs", () => {
    expect(summaryText(ERROR_TIMELINE_CONFIG, rows, "daily", [])).toMatch(
      /^Lines by level, daily from /,
    )
  })

  it("names every marker at the strip's own granularity", () => {
    const first = { timestamp: "2026-11-30T09:15:00Z", label: "New: upstream timed out" }
    const second = { timestamp: "2026-11-30T10:45:00Z", label: "New: no live upstreams" }
    const placed = placeMarkers(
      [first, second],
      rows,
      Date.parse(rows[0].timestamp),
      Date.parse("2026-11-30T23:59:59Z"),
      320,
    )
    const text = summaryText(ERROR_TIMELINE_CONFIG, rows, "daily", placed)
    expect(text).toContain(` ${first.label}, ${formatTs(first.timestamp, "daily")}.`)
    expect(text).toContain(` ${second.label}, ${formatTs(second.timestamp, "daily")}.`)
    expect(formatTs(first.timestamp, "daily")).not.toBe(formatTs(first.timestamp, "hourly"))
  })

  it("names markers whose lines carry no text", () => {
    const hourly = ["10:00", "11:00", "12:00", "13:00"].map((time) => ({
      timestamp: `2026-11-30T${time}:00+00:00`,
    }))
    const first = { timestamp: "2026-11-30T12:15:00Z", label: "New: upstream timed out" }
    const second = { timestamp: "2026-11-30T10:45:00Z", label: "New: no live upstreams" }
    const placed = placeMarkers([first, second], hourly, at("10:00:00"), at("13:59:59.999"), 400)
    expect(placed.find((entry) => entry.markers.includes(second))?.label).toBeNull()
    const text = summaryText(ERROR_TIMELINE_CONFIG, hourly, "hourly", placed)
    expect(text).toContain(` ${first.label}, ${formatTs(first.timestamp, "hourly")}.`)
    expect(text).toContain(` ${second.label}, ${formatTs(second.timestamp, "hourly")}.`)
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

  it("has no bucket for a marker inside the range but before the first bucket", () => {
    expect(
      markerBucket(
        { timestamp: "2026-11-30T10:30:00Z", label: "New" },
        buckets,
        at("10:00:00"),
        end,
      ),
    ).toBeNull()
  })

  it("has no bucket when there are no buckets", () => {
    expect(
      markerBucket({ timestamp: "2026-11-30T12:00:00Z", label: "New" }, [], start, end),
    ).toBeNull()
  })

  it("maps a marker after the final bucket's start to the final bucket", () => {
    expect(
      markerBucket({ timestamp: "2026-11-30T13:30:00Z", label: "New" }, buckets, start, end),
    ).toBe("2026-11-30T13:00:00+00:00")
  })
})

describe("placeMarkers", () => {
  const rows = [
    "2026-11-30T10:00:00+00:00",
    "2026-11-30T11:00:00+00:00",
    "2026-11-30T12:00:00+00:00",
    "2026-11-30T13:00:00+00:00",
  ].map((timestamp) => ({ timestamp }))
  const start = at("10:00:00")
  const end = at("13:59:59.999")
  // Four buckets on a 400px plot: lines at 50, 150, 250 and 350px.
  const wide = 400

  it("labels only the first marker's bucket, even when it is not the leftmost", () => {
    const biggest = { timestamp: "2026-11-30T12:10:00Z", label: "New: b", id: "b" }
    const other = { timestamp: "2026-11-30T10:10:00Z", label: "New: a", id: "a" }
    const another = { timestamp: "2026-11-30T13:10:00Z", label: "New: c", id: "c" }
    expect(placeMarkers([biggest, other, another], rows, start, end, wide)).toEqual([
      { x: "2026-11-30T10:00:00+00:00", label: null, markers: [other] },
      {
        x: "2026-11-30T12:00:00+00:00",
        label: { text: "New: b", side: "insideTopRight" },
        markers: [biggest],
      },
      { x: "2026-11-30T13:00:00+00:00", label: null, markers: [another] },
    ])
  })

  it("puts the text right of the line when the right has more room", () => {
    const marker = { timestamp: "2026-11-30T11:10:00Z", label: "New: a" }
    expect(placeMarkers([marker], rows, start, end, wide)[0].label).toEqual({
      text: "New: a",
      side: "insideTopLeft",
    })
  })

  it("puts the text left of the line when the left has more room", () => {
    const marker = { timestamp: "2026-11-30T12:10:00Z", label: "New: a" }
    expect(placeMarkers([marker], rows, start, end, wide)[0].label).toEqual({
      text: "New: a",
      side: "insideTopRight",
    })
  })

  it("counts several markers in the labelled bucket", () => {
    const first = { timestamp: "2026-11-30T13:05:00Z", label: "New: a" }
    const second = { timestamp: "2026-11-30T13:40:00Z", label: "New: b" }
    expect(placeMarkers([first, second], rows, start, end, wide, "new problems")).toEqual([
      {
        x: "2026-11-30T13:00:00+00:00",
        label: { text: "2 new problems", side: "insideTopRight" },
        markers: [first, second],
      },
    ])
  })

  it("shortens the text to the room beside the line", () => {
    // Line at 12.5px of 100px, so 82.5px to its right past the 5px offset.
    const label = "New: upstream timed out"
    const [placed] = placeMarkers(
      [{ timestamp: "2026-11-30T10:30:00Z", label }],
      rows,
      start,
      end,
      100,
    )
    const room = 100 - 12.5 - 5
    expect(placed.label?.side).toBe("insideTopLeft")
    expect(placed.label?.text.endsWith("\u2026")).toBe(true)
    expect(placed.label!.text.length * MARKER_CHAR_PX).toBeLessThanOrEqual(room)
    expect(label.startsWith(placed.label!.text.slice(0, -1))).toBe(true)
  })

  it("gives no text when not even a few characters fit", () => {
    const [placed] = placeMarkers(
      [{ timestamp: "2026-11-30T11:30:00Z", label: "New: upstream timed out" }],
      rows,
      start,
      end,
      40,
    )
    expect(placed).toEqual({
      x: "2026-11-30T11:00:00+00:00",
      label: null,
      markers: [{ timestamp: "2026-11-30T11:30:00Z", label: "New: upstream timed out" }],
    })
  })

  it("caps a long label with an ellipsis however wide the strip", () => {
    const label = "New: upstream timed out (110: Connection timed out)"
    const [placed] = placeMarkers(
      [{ timestamp: "2026-11-30T10:30:00Z", label }],
      rows,
      start,
      end,
      4000,
    )
    expect(placed.label?.text).toHaveLength(MARKER_LABEL_MAX)
    expect(placed.label?.text).toBe(`${label.slice(0, MARKER_LABEL_MAX - 1)}\u2026`)
  })

  it("keeps a label at the cap whole", () => {
    const label = "x".repeat(MARKER_LABEL_MAX)
    expect(
      placeMarkers([{ timestamp: "2026-11-30T10:30:00Z", label }], rows, start, end, 4000)[0].label
        ?.text,
    ).toBe(label)
  })

  it("drops a marker outside the range", () => {
    expect(
      placeMarkers(
        [{ timestamp: "2026-11-30T09:59:00Z", label: "New: a" }],
        rows,
        start,
        end,
        wide,
      ),
    ).toEqual([])
  })

  it("labels the first marker inside the range when the first one falls outside it", () => {
    const outside = { timestamp: "2026-11-30T09:59:00Z", label: "New: gone" }
    const inside = { timestamp: "2026-11-30T11:10:00Z", label: "New: a" }
    expect(placeMarkers([outside, inside], rows, start, end, wide)[0].label?.text).toBe("New: a")
  })

  it("places nothing without buckets", () => {
    expect(
      placeMarkers([{ timestamp: "2026-11-30T11:00:00Z", label: "New: a" }], [], start, end, wide),
    ).toEqual([])
  })
})

describe("fitLabel", () => {
  const room = (characters: number) => characters * MARKER_CHAR_PX

  it("keeps text that fits", () => {
    expect(fitLabel("New: a", room(6))).toBe("New: a")
  })

  it("cuts to the room with an ellipsis", () => {
    expect(fitLabel("abcdefghij", room(5))).toBe("abcd\u2026")
  })

  it("gives nothing when fewer than four characters fit", () => {
    expect(fitLabel("abcdefghij", room(4) - 1)).toBe("")
    expect(fitLabel("abcdefghij", room(4))).toBe("abc\u2026")
  })

  it("never splits an emoji at the cut", () => {
    expect(fitLabel("abcdef\u{1F44D}\u{1F3FD}ghij", room(8))).toBe("abcdef\u{1F44D}\u{1F3FD}\u2026")
  })

  it("never splits a combining sequence at the cut", () => {
    expect(fitLabel("abcdefe\u0301ghij", room(8))).toBe("abcdefe\u0301\u2026")
  })
  it("loads and cuts by code point where Intl.Segmenter is missing", async () => {
    const segmenter = Intl.Segmenter
    Reflect.deleteProperty(Intl, "Segmenter")
    try {
      vi.resetModules()
      const fresh = await import("./log-timeline")
      expect(fresh.fitLabel("abcdef\u{1F6A7}ghij", room(8))).toBe("abcdef\u{1F6A7}\u2026")
    } finally {
      Object.defineProperty(Intl, "Segmenter", {
        value: segmenter,
        configurable: true,
        writable: true,
      })
    }
  })
})
