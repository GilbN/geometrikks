import { describe, expect, it } from "vite-plus/test"
import { buildCatalog, findLogos, matchesUpload } from "./host-icon-catalog"
import { hostKey, logoUrl } from "./host-icons"

describe("host icons", () => {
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
      expect(logoUrl(value)).toBeUndefined()
    }
  })
  it("matches uploaded filenames with or without the extension and normalizes Unicode", () => {
    expect(matchesUpload("Blå-Server.webp", "BLA\u030A server")).toBe(true)
    expect(matchesUpload("Blå-Server.webp", "blå-server.WEBP")).toBe(true)
    expect(matchesUpload("Blå-Server.webp", "green")).toBe(false)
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
