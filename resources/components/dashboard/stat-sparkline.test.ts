import { describe, expect, it } from "vite-plus/test"

import { downsampleSparkline } from "./stat-sparkline"

describe("downsampleSparkline", () => {
  it("returns series at or below the cap untouched", () => {
    const values = Array.from({ length: 169 }, (_, i) => i)
    expect(downsampleSparkline(values)).toBe(values)
  })

  it("bounds dense series while keeping start, end, and local extrema in order", () => {
    const values = Array.from({ length: 4320 }, () => 10)
    values[0] = 3
    values[500] = 999
    values[501] = 1
    values[4319] = 7

    const reduced = downsampleSparkline(values)
    expect(reduced.length).toBeLessThanOrEqual(240)
    expect(reduced[0]).toBe(3)
    expect(reduced[reduced.length - 1]).toBe(7)
    expect(reduced).toContain(999)
    expect(reduced).toContain(1)
    expect(reduced.indexOf(999)).toBeLessThan(reduced.indexOf(1))
  })

  it("keeps flat stretches proportional to busy stretches", () => {
    const values = Array.from({ length: 4320 }, (_, i) => (i < 3600 ? 0 : (i % 7) + 1))
    const reduced = downsampleSparkline(values)
    const firstBusy = reduced.findIndex((value) => value > 0)
    expect(reduced.length).toBe(240)
    expect(firstBusy / reduced.length).toBeCloseTo(3600 / 4320, 1)
  })
})
