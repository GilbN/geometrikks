import { expect, it } from "vite-plus/test"
import { trafficStyles } from "./layers"

it("matches location counts to the point scale, including counts between stops", () => {
  const { light, dark } = trafficStyles
  expect(light.standard.pointColor(75)).toBe(
    "color-mix(in srgb, rgb(234, 179, 8), rgb(249, 115, 22) 50%)",
  )
  expect(dark.standard.pointColor(2537)).toBe("rgb(185, 28, 28)")
  for (const { colorblind } of [light, dark]) {
    const fill = colorblind.unclusteredPointLayer.paint?.["circle-color"] as unknown[]
    expect(colorblind.pointColor(1)).toBe(fill[4])
    expect(colorblind.pointColor(500)).toBe(fill.at(-3))
    expect(colorblind.pointColor(2537)).toBe(fill.at(-1))
  }
})

it("keeps the original heatmap on both basemaps and reverses only the blue scale", () => {
  const { light, dark } = trafficStyles
  expect(light.standard.heatmap).toEqual(dark.standard.heatmap)
  const standard = light.standard.heatmap
  const heat = standard.layer.paint?.["heatmap-color"] as unknown[]
  expect(heat.slice(2, 7)).toEqual([
    ["heatmap-density"],
    0,
    "rgba(0, 0, 0, 0)",
    0.05,
    "rgba(65, 105, 225, 0.5)",
  ])
  expect(heat.slice(-2)).toEqual([1, "rgba(220, 20, 60, 1)"])
  expect(standard.gradient).toContain("rgba(255, 255, 0, 0.8) 45%")
  function blueColors(style: typeof light) {
    const blue = style.colorblind.heatmap.layer.paint?.["heatmap-color"] as unknown[]
    return blue.slice(6).filter((_, index) => index % 2 === 0)
  }
  expect(blueColors(dark)).toEqual(blueColors(light).reverse())
})

it("keeps empty heat transparent and outlines low counts against the basemap", () => {
  for (const [scheme, { colorblind: style }] of Object.entries(trafficStyles)) {
    const heat = style.heatmap.layer.paint?.["heatmap-color"] as unknown[]
    expect(heat.slice(2, 5)).toEqual([["heatmap-density"], 0, "rgba(0, 0, 0, 0)"])
    for (const [layer, count] of [
      [style.clusterLayer, "sum_event_count"],
      [style.unclusteredPointLayer, "eventCount"],
    ] as const) {
      const fill = layer.paint?.["circle-color"] as unknown[]
      expect(fill.slice(2, 5)).toEqual([["get", count], 1, heat[6]])
      expect(layer.paint?.["circle-stroke-color"]).toBe(scheme === "dark" ? "#a6daff" : "#0e3e78")
    }
  }
})

it("outlines marker counts only in Colorblind friendly mode", () => {
  for (const { standard, colorblind } of Object.values(trafficStyles)) {
    for (const layer of ["clusterCountLayer", "unclusteredPointLabelLayer"] as const) {
      expect(standard[layer].paint?.["text-halo-width"]).toBe(0)
      expect(colorblind[layer].paint?.["text-halo-width"]).toBeGreaterThan(0)
    }
  }
})

it("keeps the Standard marker scales and matches the legend's top color", () => {
  const highColor = "rgba(185, 28, 28, 1)"
  for (const standard of new Set([trafficStyles.light.standard, trafficStyles.dark.standard])) {
    expect(standard.countGradient.endsWith(highColor)).toBe(true)
    for (const [layer, count, max, opacity] of [
      [standard.clusterLayer, "sum_event_count", 5000, 0.4],
      [standard.unclusteredPointLayer, "eventCount", 1000, 0.35],
    ] as const) {
      const fill = layer.paint?.["circle-color"] as unknown[]
      const stroke = layer.paint?.["circle-stroke-color"] as unknown[]
      expect(fill.slice(2, 5)).toEqual([["get", count], 1, `rgba(34, 197, 94, ${opacity})`])
      expect(stroke[2]).toEqual(["get", count])
      expect(stroke.slice(-2)).toEqual([max, highColor])
    }
  }
})
