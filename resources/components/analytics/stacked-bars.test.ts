import { describe, expect, it } from "vite-plus/test"
import { buildStackedBarPaths } from "./stacked-bars"

const PLOT = { x: 40, y: 10, width: 200, height: 100 }
const linearY = (max: number) => (v: number) => PLOT.y + PLOT.height - (v / max) * PLOT.height

describe("buildStackedBarPaths", () => {
  it("builds one path per stacked series and skips empty buckets", () => {
    const rows = [
      { timestamp: "t0", a: 50, b: 25 },
      { timestamp: "t1", a: 0, b: 0 },
      { timestamp: "t2", a: 20, b: 0 },
    ]
    const xMap: Record<string, number> = { t0: 70, t1: 140, t2: 210 }
    const result = buildStackedBarPaths({
      rows,
      series: [
        { dataKey: "a", fill: "var(--chart-1)" },
        { dataKey: "b", fill: "var(--chart-2)" },
      ],
      plot: PLOT,
      xAt: (t) => xMap[t],
      yAt: linearY(100),
    })

    expect(result).toHaveLength(2)
    expect(result[0].count).toBe(2)
    expect(result[1].count).toBe(1)
    // t0 has b on top (rounded arc), t2 has a on top (rounded arc).
    expect(result[0].d).toContain("A2,2")
    expect(result[1].d).toContain("A2,2")
  })

  it("expands stacked values to 0..1 when stackOffset is expand", () => {
    const rows = [
      { timestamp: "t0", a: 30, b: 70 },
      { timestamp: "t1", a: 0, b: 0 },
    ]
    const result = buildStackedBarPaths({
      rows,
      series: [
        { dataKey: "a", fill: "var(--chart-1)" },
        { dataKey: "b", fill: "var(--chart-2)" },
      ],
      plot: PLOT,
      xAt: (t) => (t === "t0" ? 90 : 190),
      yAt: linearY(1),
      stackOffset: "expand",
    })

    expect(result[0].count).toBe(1)
    expect(result[1].count).toBe(1)
    // Segment b reaches plot.y (10) at cumulative share 1.
    expect(result[1].d).toContain(",10H")
  })

  it("handles single-series bars and clamps clipped spikes to the plot top", () => {
    const rows = [
      { timestamp: "t0", total: 50 },
      { timestamp: "t1", total: 500 },
    ]
    const result = buildStackedBarPaths({
      rows,
      series: [{ dataKey: "total", fill: "var(--chart-2)" }],
      plot: PLOT,
      xAt: (t) => (t === "t0" ? 90 : 190),
      yAt: linearY(100),
    })

    expect(result).toHaveLength(1)
    expect(result[0].count).toBe(2)
    // Clipped spike at 500 clamps to plot.y = 10 rather than drawing above it.
    expect(result[0].d).toContain(",10H")
    expect(result[0].d).not.toContain("-")
  })

  it("merges dense touching bars into one closed polygon per contiguous run", () => {
    const rows = Array.from({ length: 150 }, (_, i) => ({
      timestamp: `t${i}`,
      a: i === 75 ? 0 : 40 + (i % 10),
      b: i === 75 ? 0 : 20,
    }))
    const step = PLOT.width / rows.length
    const result = buildStackedBarPaths({
      rows,
      series: [
        { dataKey: "a", fill: "var(--chart-1)" },
        { dataKey: "b", fill: "var(--chart-2)" },
      ],
      plot: PLOT,
      xAt: (t) => PLOT.x + (Number(t.slice(1)) + 0.5) * step,
      yAt: linearY(100),
    })

    expect(result[0].count).toBe(149)
    expect(result[1].count).toBe(149)
    // One empty gap at index 75 splits each series into exactly 2 closed subpaths.
    expect(result[0].d.match(/Z/g)).toHaveLength(2)
    expect(result[1].d.match(/Z/g)).toHaveLength(2)
  })

  it("draws centered inset overlay bars when mode is overlay", () => {
    const rows = [
      { timestamp: "t0", events: 100, ips: 40 },
      { timestamp: "t1", events: 80, ips: 30 },
    ]
    const result = buildStackedBarPaths({
      rows,
      series: [
        { dataKey: "events", fill: "var(--chart-1)" },
        { dataKey: "ips", fill: "var(--chart-2)", widthRatio: 0.5 },
      ],
      plot: PLOT,
      xAt: (t) => (t === "t0" ? 90 : 190),
      yAt: linearY(100),
      mode: "overlay",
    })

    expect(result[0].count).toBe(2)
    expect(result[1].count).toBe(2)
    // Events bar width is 80 (50..130 centered on 90); inset IPs bar width is 40 (70..110).
    expect(result[0].d).toContain("M50,")
    expect(result[0].d).toContain("130,")
    expect(result[1].d).toContain("M70,")
    expect(result[1].d).toContain("110,")
  })

  it("keeps a zero-value bucket split even when sub-pixel phone slots overlap", () => {
    // 500 buckets in 200 px => 0.4 px slot width (< 0.75 px min bar width).
    const rows = Array.from({ length: 500 }, (_, i) => ({
      timestamp: `t${i}`,
      a: 50,
      b: i === 250 ? 0 : 20,
    }))
    const step = PLOT.width / rows.length
    const result = buildStackedBarPaths({
      rows,
      series: [
        { dataKey: "a", fill: "var(--chart-1)" },
        { dataKey: "b", fill: "var(--chart-2)" },
      ],
      plot: PLOT,
      xAt: (t) => PLOT.x + (Number(t.slice(1)) + 0.5) * step,
      yAt: linearY(100),
    })

    expect(result[0].d.match(/Z/g)).toHaveLength(1)
    expect(result[1].d.match(/Z/g)).toHaveLength(2)
  })
})
