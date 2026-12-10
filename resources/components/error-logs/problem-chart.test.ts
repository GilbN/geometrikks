import { describe, expect, it } from "vite-plus/test"

import { firstSeenBucket, problemAxisTicks } from "./problem-chart"

const hourly = (from: string, count: number) =>
  Array.from({ length: count }, (_, index) =>
    new Date(Date.parse(from) + index * 3_600_000).toISOString(),
  )

describe("firstSeenBucket", () => {
  const buckets = hourly("2026-12-03T10:00:00.000Z", 6)
  const window = {
    fromTimestamp: "2026-12-03T10:20:00.000Z",
    toTimestamp: "2026-12-03T15:20:00.000Z",
  }

  it("draws no marker when the problem started before the range, even inside its first bucket", () => {
    expect(firstSeenBucket("2026-12-03T10:05:00.000Z", buckets, window)).toBeNull()
  })

  it("draws no marker when the problem started after a past range ended", () => {
    expect(firstSeenBucket("2026-12-03T15:40:00.000Z", buckets, window)).toBeNull()
  })

  it("marks the bucket that holds a first line inside the range", () => {
    expect(firstSeenBucket("2026-12-03T12:30:00.000Z", buckets, window)).toBe(
      "2026-12-03T12:00:00.000Z",
    )
  })

  it("runs a range without an end to now", () => {
    const open = { fromTimestamp: window.fromTimestamp }
    const now = Date.parse("2026-12-03T15:45:00.000Z")
    expect(firstSeenBucket("2026-12-03T15:30:00.000Z", buckets, open, now)).toBe(
      "2026-12-03T15:00:00.000Z",
    )
    expect(firstSeenBucket("2026-12-03T15:50:00.000Z", buckets, open, now)).toBeNull()
  })
})

describe("problemAxisTicks", () => {
  it("labels hours on a range of a few hours", () => {
    const axis = problemAxisTicks(hourly("2026-12-03T10:00:00.000Z", 6), "hourly", 400)
    expect(axis.ticks?.length).toBeGreaterThan(0)
  })

  it("labels days on a range of a week", () => {
    const buckets = hourly("2026-11-26T00:00:00.000Z", 24 * 7)
    const axis = problemAxisTicks(buckets, "hourly", 480)
    expect(axis.ticks?.length).toBeGreaterThan(1)
    for (const tick of axis.ticks ?? []) expect(new Date(tick).getHours()).toBe(0)
  })

  it("leaves daily buckets to the chart and reads them as dates", () => {
    const day = "2026-12-01T12:00:00.000Z"
    const axis = problemAxisTicks([day], "daily", 400)
    expect(axis.ticks).toBeUndefined()
    expect(axis.format(day)).toBe(
      new Date(day).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
    )
  })
})
