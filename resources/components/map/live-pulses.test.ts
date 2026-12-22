import { expect, it } from "vite-plus/test"
import { makeDemoRequests } from "@/lib/demo-traffic"
import { dataColors, HTTP_CLASSES, visionPalettes } from "@/lib/color-vision"
import { VISION_OPTIONS } from "@/lib/theme"
import { createTransmission, buildFrame, liveLayers } from "./live-pulses"
import { bannedCountLayer } from "./layers"
import { COUNT_SHIELD, imageId, registerTrafficImages } from "./bannedRingImage"

it("shows the worst arrival even if two packets occupied the same cell", () => {
  const [sample] = makeDemoRequests(0, 1, 0)
  const first = createTransmission(
    { ...sample, id: "ok", coordinates: [-15, 0], statusClass: "2xx", decisionType: "captcha" },
    [0, 0],
    0,
    true,
  )!
  const second = createTransmission(
    { ...sample, id: "error", coordinates: [20, 0], statusClass: "5xx", decisionType: "custom" },
    [0, 0],
    0,
    true,
  )!
  const missing = createTransmission(
    { ...sample, id: "missing", log: null, coordinates: [45, 0], statusClass: "unknown" },
    [60, 0],
    0,
    true,
  )!
  const flights = [first, second, missing]
  const before = buildFrame(flights, 1099).features.map((f) => f.properties)
  expect(before.filter((row) => row?.kind === "packet").map((row) => row?.requestId)).toEqual([
    "ok",
    "missing",
  ])
  expect(before.find((row) => row?.kind === "origin" && row.requestId === "error")?.decision).toBe(
    "custom",
  )
  expect(before.find((row) => row?.kind === "packet")?.decision).toBe("captcha")
  const arrivals = buildFrame(flights, 1200).features.filter(
    (f) => f.properties?.kind === "destination",
  )
  expect(arrivals.map((f) => f.properties?.status)).toEqual(["5xx", "unknown"])
  expect(before.every((row) => row && !Object.hasOwn(row, "color"))).toBe(true)
})

it("keeps images and paint in sync across palette changes and a style reload", () => {
  const ids = new Set<string>()
  const listeners = new Set<() => void>()
  const map = {
    hasImage: (id: string) => ids.has(id),
    addImage: (id: string) => {
      ids.add(id)
      for (const callback of listeners) callback()
    },
    on: (_event: string, fn: () => void) => listeners.add(fn),
    off: (_event: string, fn: () => void) => listeners.delete(fn),
  }
  let draws = 0
  const draw = () => {
    draws++
    return { width: 1, height: 1, data: new Uint8ClampedArray(4) }
  }
  registerTrafficImages(map, visionPalettes.standard.light, false, draw)()
  expect([...ids]).toEqual([imageId(COUNT_SHIELD, visionPalettes.standard.light)])
  for (const vision of VISION_OPTIONS)
    for (const scheme of ["light", "dark"] as const) {
      const palette = visionPalettes[vision][scheme]
      const stop = registerTrafficImages(map, palette, true, draw)
      const layers = liveLayers(palette)
      const serialized = JSON.stringify([...layers, bannedCountLayer(palette)])
      for (const status of [...HTTP_CLASSES, "unknown"] as const) {
        expect(serialized).toContain(dataColors[vision][scheme][status])
      }
      for (const id of serialized.match(/traffic-[a-z0-9-]+/g) ?? []) expect(ids.has(id)).toBe(true)
      expect(layers.filter((layer) => layer.type === "symbol").map((layer) => layer.id)).toEqual([
        "live-decision",
      ])
      const ring = layers.find((layer) => layer.id === "live-decision")
      expect(ring?.layout).not.toHaveProperty("icon-offset")
      for (const id of ["live-origin-core", "live-packet-core"]) {
        const core = layers.find((layer) => layer.id === id)
        expect(core?.type).toBe("circle")
        expect(core?.paint).toHaveProperty(
          "circle-stroke-color",
          layers.find((layer) => layer.type === "line")?.paint?.["line-color"],
        )
      }
      const count = draws
      for (const callback of listeners) callback()
      expect(draws).toBe(count)
      ids.clear()
      for (const callback of listeners) callback()
      expect(ids.size).toBe(4)
      stop()
      expect(listeners.size).toBe(0)
    }
})
