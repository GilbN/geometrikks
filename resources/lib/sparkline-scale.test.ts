import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vite-plus/test"

import { Sparkline } from "@/components/sparkline"
import { smooth, sparklinePoints } from "./sparkline-scale"

const ys = (values: number[], baseline: "zero" | "low") =>
  sparklinePoints(values, baseline, 200, 28).map(([, y]) => y)

describe("sparklinePoints from zero", () => {
  it("scales from zero to the peak", () => {
    expect(ys([0, 5, 10], "zero")).toEqual([27, 14, 1])
  })
  it("draws a constant series along the top", () => {
    expect(ys([5, 5, 5], "zero")).toEqual([1, 1, 1])
  })
  it("never scales a trickle above a peak of 1", () => {
    expect(ys([0, 0.2], "zero")).toEqual([27, expect.closeTo(21.8, 5)])
  })
  it("spreads the points across the width", () => {
    expect(sparklinePoints([1, 2, 3], "zero", 200, 28).map(([x]) => x)).toEqual([0, 100, 200])
  })
})

describe("sparklinePoints from the low", () => {
  it("scales from 80% of the lowest value", () => {
    expect(ys([55, 70], "low")).toEqual([16, 1])
  })
  it("draws all zeros along the bottom", () => {
    expect(ys([0, 0, 0], "low")).toEqual([27, 27, 27])
  })
  it("draws a constant series at mid-height", () => {
    expect(ys([64, 64, 64], "low")).toEqual([14, 14, 14])
  })
  it("never yields NaN", () => {
    for (const values of [
      [0, 0],
      [3, 3],
      [0, 9],
      [1e9, 1e9 + 1],
    ]) {
      expect(ys(values, "low").every(Number.isFinite)).toBe(true)
    }
  })
})

const polylineYs = (markup: string) =>
  /<polyline points="([^"]+)"/
    .exec(markup)![1]
    .split(" ")
    .map((point) => Number(point.split(",")[1]))

describe("Sparkline", () => {
  it("keeps a spike when smoothing is off", () => {
    const markup = renderToStaticMarkup(
      createElement(Sparkline, { values: [0, 0, 10, 0, 0], smooth: false }),
    )
    expect(polylineYs(markup)[2]).toBe(1)
  })
  it("smooths by default", () => {
    const markup = renderToStaticMarkup(createElement(Sparkline, { values: [0, 0, 10, 0, 0] }))
    expect(polylineYs(markup)[2]).toBeGreaterThan(1)
  })
  it("keeps the default class", () => {
    const markup = renderToStaticMarkup(createElement(Sparkline, { values: [1, 2] }))
    expect(markup).toContain('class="block h-7 w-full"')
  })
})

describe("smooth", () => {
  it("averages each sample over its neighbours", () => {
    expect(smooth([0, 0, 10, 0, 0], 3)).toEqual([0, 10 / 3, 10 / 3, 10 / 3, 0])
  })

  it("averages edge samples over the window they have", () => {
    expect(smooth([6, 0, 0], 3)).toEqual([3, 2, 0])
  })

  it("flattens a burst comb into a rhythm", () => {
    const comb = [4, 0, 0, 4, 0, 0, 4, 0, 0]
    const smoothed = smooth(comb, 5)

    // The spikes and the troughs converge on the underlying rate.
    expect(Math.max(...smoothed) - Math.min(...smoothed)).toBeLessThan(
      Math.max(...comb) - Math.min(...comb),
    )
  })

  it("leaves the series alone when there is nothing to average over", () => {
    expect(smooth([1, 2, 3], 1)).toEqual([1, 2, 3])
    expect(smooth([], 5)).toEqual([])
  })
})
