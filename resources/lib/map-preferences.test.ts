import { afterEach, describe, expect, it, vi } from "vite-plus/test"
import {
  loadAttributionPreference,
  loadLayerPreference,
  loadLivePreference,
  loadMapControlsPreference,
  loadSatellitePreference,
  saveAttributionPreference,
  saveLayerPreference,
  saveLivePreference,
  saveMapControlsPreference,
  saveSatellitePreference,
} from "@/lib/map-preferences"

function stubStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  })
  return data
}

afterEach(() => vi.unstubAllGlobals())

describe("map preferences", () => {
  it("defaults to markers and live off", () => {
    stubStorage()
    expect(loadLayerPreference()).toBe("markers")
    expect(loadLivePreference()).toBe(false)
  })
  it("round-trips explicit choices", () => {
    const data = stubStorage()
    saveLayerPreference("heatmap")
    saveLivePreference(true)
    expect(data.get("geometrikks-map-layer")).toBe("heatmap")
    expect(loadLayerPreference()).toBe("heatmap")
    saveLayerPreference("banned")
    expect(loadLayerPreference()).toBe("banned")
    expect(loadLivePreference()).toBe(true)
  })
  it("opens desktop controls unless the user hid them", () => {
    const data = stubStorage()
    expect(loadMapControlsPreference()).toBe(true)
    data.set("geometrikks-map-controls", "invalid")
    expect(loadMapControlsPreference()).toBe(true)
    saveMapControlsPreference(false)
    expect(loadMapControlsPreference()).toBe(false)
    saveMapControlsPreference(true)
    expect(loadMapControlsPreference()).toBe(true)
  })
  it("defaults the attribution to expanded and round-trips a collapse", () => {
    const data = stubStorage()
    expect(loadAttributionPreference()).toBe(true)
    saveAttributionPreference(false)
    expect(data.get("geometrikks-map-attribution")).toBe("false")
    expect(loadAttributionPreference()).toBe(false)
    saveAttributionPreference(true)
    expect(loadAttributionPreference()).toBe(true)
  })
  it("defaults satellite to off and round-trips turning it on", () => {
    const data = stubStorage()
    expect(loadSatellitePreference()).toBe(false)
    saveSatellitePreference(true)
    expect(data.get("geometrikks-map-satellite")).toBe("true")
    expect(loadSatellitePreference()).toBe(true)
  })
  it("survives a missing localStorage", () => {
    // no stub at all: loaders must return defaults, savers must not throw
    expect(loadLayerPreference()).toBe("markers")
    expect(() => saveLivePreference(true)).not.toThrow()
    expect(loadMapControlsPreference()).toBe(true)
    expect(() => saveMapControlsPreference(false)).not.toThrow()
    expect(loadAttributionPreference()).toBe(true)
    expect(() => saveAttributionPreference(false)).not.toThrow()
    expect(loadSatellitePreference()).toBe(false)
    expect(() => saveSatellitePreference(true)).not.toThrow()
  })
})
