import { describe, expect, it } from "vite-plus/test"
import { analyticsSearchSchema, decodeAnalyticsSearch } from "@/lib/analytics-search"
import {
  hostLabels,
  changeAxis,
  columnGroups,
  initialFlow,
  layouts,
  logSearch,
  summarize,
} from "./model"
import type { TrafficFlowResponse } from "@/generated/api/types.gen"

const base = {
  country: "US",
  asn: 64496,
  organization: "Example",
  server: "edge",
  host: "one.example",
}
const data: TrafficFlowResponse = {
  startDate: "2026-12-01T01:00:00+00:00",
  endDate: "2026-12-01T02:00:00+00:00",
  cells: [
    { ...base, status: "2xx", hits: 17 },
    { ...base, status: "5xx", hits: 3 },
    { ...base, server: "other", country: "NO", host: "two.example", status: "5xx", hits: 2 },
    { ...base, asn: null, host: null, status: "other", hits: 1 },
  ],
}

describe("Traffic flow", () => {
  it("keeps distinct service names and enough of the domain to tell shared names apart", () => {
    const hosts = [
      "auth1",
      "auth2",
      "acct1",
      "acct2",
      "home",
      "homeassistant",
      "jellyfin",
      "jellyseerr",
    ]
    expect([...hostLabels(hosts.map((name) => name + ".example.com")).labels.values()]).toEqual(
      hosts,
    )
    expect([
      ...hostLabels([
        "cloud.example.com",
        "cloud.example.net",
        "api.dev.example.com",
        "api.prod.example.com",
      ]).labels.values(),
    ]).toEqual(["cloud.example.com", "cloud.example.net", "api.dev", "api.prod"])
  })

  it("keeps IPs intact and lists hosts with matching prefixes and endings", () => {
    const hosts = [
      "production-east-node1-prod",
      "production-west-node1-prod",
      "production-east-node2-prod",
      "production-west-node2-prod",
      "api",
    ]
    const { labels, key } = hostLabels(hosts)
    expect([...labels.values()]).toEqual(hosts)
    expect(key).toEqual(hosts.slice(0, 4))
    const ips = ["192.0.2.10", "198.51.100.10"]
    expect([...hostLabels(ips).labels.values()]).toEqual(ips)
  })
  it("swaps occupied columns and rejects duplicates in a link", () => {
    expect(changeAxis(initialFlow.axes, 0, "status")).toEqual(["status", "host", "country"])
    expect(
      analyticsSearchSchema.parse({ flow: { ...initialFlow, axes: ["host", "host", "country"] } })
        .flow,
    ).toBeUndefined()
  })
  it("keeps hidden selections but lifts status for response rates", () => {
    const flow = summarize(data.cells, {
      axes: layouts[2].axes,
      side: 1,
      pins: { asn: 64496, status: "5xx" },
    })
    expect(flow.total).toBe(5)
    expect(flow.baseline).toBe(23)
    expect(flow.top).toMatchObject({ key: "edge", matching: 3, hits: 20 })
    expect(flow.group).toBe("server")
  })
  it("counts replacement hosts without widening the bands or losing a hidden server selection", () => {
    const pins = { host: null, server: "edge" }
    const { rows } = summarize(data.cells, { ...initialFlow, pins })
    const hosts = columnGroups(data.cells, new Set(rows), "host", pins)
    expect(hosts.map(({ key, hits, count }) => [key, hits, count])).toEqual([
      ["one.example", 0, 20],
      ["two.example", 0, 0],
      [null, 1, 1],
    ])
  })
  it("uses all named values for Other and keeps unrelated filters and the inclusive log window", () => {
    const filters = decodeAnalyticsSearch({
      host: ["one.example", "two.example", "three.example"],
      asnx: [64497],
      ipx: ["192.0.2.1"],
      city: ["Oslo"],
    })
    const search = logSearch(data, filters, {
      ...initialFlow,
      pins: { host: null, asn: null, status: "other", server: "edge" },
    })
    expect(search).toMatchObject({
      host: ["three.example"],
      asnx: [64497, 64496],
      ipx: ["192.0.2.1"],
      city: ["Oslo"],
      server: ["edge"],
      statusx: ["2xx", "3xx", "4xx", "5xx"],
      logWindow: { from: "2026-12-01T01:00:00.000Z", to: "2026-12-01T01:59:59.999999Z" },
    })
  })
  it("drops Other selections from a top-five link but keeps a server named other", () => {
    const { flow } = analyticsSearchSchema.parse({
      flow: {
        ...initialFlow,
        hideOther: true,
        pins: { host: null, asn: null, status: "other", server: "other", country: "NO" },
      },
    })
    expect(flow?.pins).toEqual({ server: "other", country: "NO" })
  })
  it("limits the full layout and response mix without filtering unused dimensions", () => {
    const cells = [
      { ...base, host: null, status: "5xx", hits: 10 },
      { ...base, status: "other", hits: 4 },
      { ...base, asn: null, status: "2xx", hits: 3 },
    ] satisfies TrafficFlowResponse["cells"]
    const state = { ...initialFlow, axes: layouts[2].axes, hideOther: true } as const
    const flow = summarize(cells, state)
    expect(flow.total).toBe(3)
    expect(flow.target).toBe("2xx")
    expect(flow.top.mix.map(({ status }) => status)).toEqual(["2xx", "3xx", "4xx", "5xx"])
    expect(summarize(cells, { ...state, axes: layouts[1].axes }).total).toBe(0)
  })
  it("opens the top values in Access Logs and narrows a pinned column", () => {
    const state = {
      ...initialFlow,
      hideOther: true,
      pins: { country: "NO" },
    } as const
    const search = logSearch(data, decodeAnalyticsSearch({ asnx: [64497] }), state)
    expect(search).toMatchObject({
      country: ["NO"],
      host: ["one.example", "two.example"],
      status: ["2xx", "5xx"],
      asnx: [64497],
    })
    expect(search.asn).toBeUndefined()
    expect(search.server).toBeUndefined()
  })
})
