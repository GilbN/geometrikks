import { describe, expect, it } from "vite-plus/test"
import { buildCatalog, findLogos, iconName, matchesUpload } from "./host-icon-catalog"
import { hostKey, hostSummary, logoUrl, sameIcon } from "./host-icons"

describe("host icons", () => {
  it("ignores case and keeps the HTTP port", () => {
    expect(hostKey(" Media.example:8080 ")).toBe("media.example:8080")
  })
  it("counts custom and generated initials together and keeps numeric logos separate", () => {
    const choices = new Map([
      ["a.example", "initial:0"],
      ["b.example", "1password"],
      ["d.example", "initial:Ø"],
    ])
    expect(hostSummary([...choices.keys(), "c.example"], choices)).toBe("1 logo · 3 initials")
    expect(iconName("initial:0")).toBe("Custom initial · 0")
    expect(logoUrl("initial:0", "light")).toBeUndefined()
  })
  it("rejects remote URLs, path segments and SVGs", () => {
    for (const value of [
      "https://example.com/logo",
      "../logo",
      "data:image/svg+xml;base64,AAAA",
      "file:bad",
      "",
    ]) {
      expect(logoUrl(value, "dark")).toBeUndefined()
    }
  })
  it("matches uploaded filenames with or without the extension and normalizes Unicode", () => {
    expect(matchesUpload("Blå-Server.webp", "BLA\u030A server")).toBe(true)
    expect(matchesUpload("Blå-Server.webp", "blå-server.WEBP")).toBe(true)
    expect(matchesUpload("Blå-Server.webp", "green")).toBe(false)
  })
  it("matches saved variants and keeps uploads and unrelated artwork unchanged", () => {
    expect(logoUrl("docker", "dark")).toContain("/docker-light.webp?")
    expect(logoUrl("docker-light", "light")).toContain("/docker.webp?")
    expect(logoUrl("portainer", "dark")).toContain("/portainer-dark.webp?")
    expect(logoUrl("unpaired-example", "light")).toBe(logoUrl("unpaired-example", "dark"))
    const upload = "upload:00000000-0000-4000-8000-000000000001"
    expect(logoUrl(upload, "dark")).toBe(logoUrl(upload, "light"))
    expect(sameIcon("docker", "docker-light")).toBe(true)
    expect(sameIcon("ibm", "ibm-light")).toBe(true)
    expect(sameIcon("initial:Æ", "initial:Ø")).toBe(false)
    expect(sameIcon("anthropic", "anthropic-dark")).toBe(false)
    expect(iconName("anthropic-light")).toBe("Anthropic Adaptive")
    expect(iconName("docker-light")).toBe("Docker")
  })
  it("groups variants without losing search aliases or listing absent artwork", () => {
    const results = buildCatalog([
      ["github-light", ["octocat"]],
      ["github", []],
      ["github-lightning", []],
      ["docker-light", []],
    ])
    expect(findLogos(results, "github light").map((logo) => logo.id)).toEqual([
      "github",
      "github-lightning",
    ])
    expect(findLogos(results, "OCTOCAT").map((logo) => logo.id)).toEqual(["github"])
    expect(findLogos(results, "docker").map((logo) => logo.id)).toEqual(["docker-light"])
  })
})
