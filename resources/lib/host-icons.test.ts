import { afterEach, describe, expect, it, vi } from "vite-plus/test"
import { buildCatalog, findLogos } from "./host-icon-catalog"
import { hostKey, isChoice, saveChoice } from "./host-icons"

describe("host icons", () => {
  afterEach(() => vi.unstubAllGlobals())
  it("ignores case and keeps the HTTP port", () => {
    expect(hostKey(" Media.example:8080 ")).toBe("media.example:8080")
  })
  it("rejects remote URLs, path segments and SVGs", () => {
    for (const value of [
      "https://example.com/logo",
      "../logo",
      "data:image/svg+xml;base64,AAAA",
      "file:bad",
      "",
    ]) {
      expect(isChoice(value)).toBe(false)
    }
  })
  it("leaves a newer choice in place when Undo runs from another tab", () => {
    const storage = new Map<string, string>()
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key),
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    })
    expect(saveChoice("Photos", "immich", undefined)).toBe(true)
    expect(saveChoice("photos", "nextcloud", "immich")).toBe(true)
    expect(saveChoice("photos", undefined, "immich")).toBe(false)
    expect([...storage.values()]).toEqual(["nextcloud"])
  })
  it("searches variant names and aliases without listing absent artwork", () => {
    const results = buildCatalog([
      ["home-assistant-dark", ["hass"]],
      ["home-assistant", []],
    ])
    expect(findLogos(results, "home assistant").map((logo) => logo.id)).toEqual([
      "home-assistant",
      "home-assistant-dark",
    ])
    expect(findLogos(results, "HASS").map((logo) => logo.id)).toEqual(["home-assistant-dark"])
  })
})
