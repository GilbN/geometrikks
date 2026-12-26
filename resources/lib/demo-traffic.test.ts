import { describe, expect, it } from "vite-plus/test"
import { makeDemoRequests } from "./demo-traffic"

describe("makeDemoRequests", () => {
  it("produces every status class across a full cycle", () => {
    const classes = makeDemoRequests(0, 100, 1000).map((request) => request.statusClass)
    expect(new Set(classes)).toEqual(new Set(["2xx", "3xx", "4xx", "5xx"]))
    expect(classes.filter((status) => status === "2xx").length).toBeGreaterThan(60)
  })

  it("includes banned and captcha IPs, and they are threats", () => {
    const flagged = makeDemoRequests(0, 100, 1000).filter((r) => r.banned)

    expect(flagged.length).toBeGreaterThan(0)
    expect(flagged.every((r) => r.threat)).toBe(true)
    expect(flagged.some((r) => r.decisionType === "ban")).toBe(true)
    expect(flagged.some((r) => r.decisionType === "captcha")).toBe(true)
  })

  it("gives every request an id, coordinates, and a log line", () => {
    const requests = makeDemoRequests(0, 20, 1000)
    expect(requests).toHaveLength(20)
    expect(requests.slice(3, 5)).toEqual(makeDemoRequests(3, 2, 1000))
    expect(new Set(requests.map((request) => request.coordinates?.join())).size).toBeGreaterThan(1)
    expect(new Set(requests.map((r) => r.id)).size).toBe(20)
    expect(requests.every((r) => r.coordinates !== null)).toBe(true)
    expect(requests.every((r) => r.log !== null)).toBe(true)
  })
})
