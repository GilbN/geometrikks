import { afterEach, expect, it, vi } from "vite-plus/test"
import { hostColor, reserveHostColor } from "./host-colors"
import { VISION_OPTIONS } from "./theme"

afterEach(() => vi.unstubAllGlobals())

it("uses each color once before reusing colors for later hosts", () => {
  let raw = "[]"
  vi.stubGlobal("localStorage", {
    getItem: () => raw,
    setItem: (_key: string, value: string) => {
      raw = value
    },
  })
  const hosts = ["api.test", "api.test:80", ...Array.from({ length: 10 }, (_, n) => "host" + n)]
  reserveHostColor(" API.test ", [])
  for (const host of hosts) {
    const preview = hostColor(host, JSON.parse(raw), true)
    reserveHostColor(host, [])
    expect(hostColor(host, JSON.parse(raw))).toEqual(preview)
  }
  const overflow = hostColor("extra.test", hosts)
  reserveHostColor("extra.test", [])
  const saved = JSON.parse(raw)
  expect(saved).toEqual(hosts)
  const assigned = hosts.map((host) => hostColor(host, saved))
  for (const vision of VISION_OPTIONS) {
    expect(new Set(assigned.map((pair) => pair[vision])).size).toBe(12)
  }
  expect(assigned).toContain(overflow)
})

it("rejects the entire list if any saved assignment is invalid", () => {
  for (let raw of ["{", '["a","a"]', '["a",42]', '["A"]', '[""]']) {
    vi.stubGlobal("localStorage", {
      getItem: () => raw,
      setItem: (_key: string, value: string) => {
        raw = value
      },
    })
    reserveHostColor("api.test", [])
    expect(JSON.parse(raw)).toEqual(["api.test"])
  }
})
