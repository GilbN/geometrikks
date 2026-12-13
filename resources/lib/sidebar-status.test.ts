import { describe, expect, it } from "vite-plus/test"
import type { SidebarIngestionVariant } from "@/components/settings/status-logic"
import { formatNumber } from "./format-number"
import {
  footerTraffic,
  formatNavCount,
  formatRateValue,
  formatRequestRate,
  ingestionInFooter,
  liveTraffic,
  liveTrafficDescription,
  navCountText,
  newProblemsCount,
  requestsPerMinute,
  type LiveTraffic,
} from "./sidebar-status"

const CHECKED_AT = "2026-12-05T12:31:20Z"

/** ISO time `minutes` minutes after 12:00 UTC (negative goes back). */
const at = (minutes: number, seconds = 0) =>
  new Date(Date.UTC(2026, 11, 5, 12, minutes, seconds)).toISOString()

type AgentOptions = {
  written5M?: number | null
  perMinute?: number[] | null
  until?: string | null
  lastSeen?: string
  checkingIn?: boolean
  isSelf?: boolean
  noPayload?: boolean
}

const agent = ({
  written5M = 50,
  perMinute,
  until,
  lastSeen = CHECKED_AT,
  checkingIn = true,
  isSelf = false,
  noPayload = false,
}: AgentOptions = {}) => ({
  checkingIn,
  isSelf,
  lastSeen,
  payload: noPayload
    ? null
    : {
        written5M,
        ...(perMinute !== undefined && { writtenPerMinute: perMinute }),
        ...(until !== undefined && { writtenPerMinuteUntil: until }),
      },
})

const response = (instances: ReturnType<typeof agent>[], checkedAt = CHECKED_AT) => ({
  checkedAt,
  instances,
})

const counting = (from: number, length: number) => Array.from({ length }, (_, i) => from + i)

describe("liveTraffic rate", () => {
  it("is null without instances or counts", () => {
    expect(liveTraffic(undefined).rate).toBeNull()
    expect(liveTraffic(response([])).rate).toBeNull()
    expect(
      liveTraffic(response([agent({ written5M: null }), agent({ noPayload: true })])).rate,
    ).toBeNull()
  })
  it("sums the 5-minute counts of instances checking in", () => {
    const instances = [
      agent({ written5M: 100 }),
      agent({ written5M: 15 }),
      agent({ written5M: null }),
    ]
    expect(liveTraffic(response(instances)).rate).toBe(23)
  })
  it("skips instances that stopped checking in", () => {
    const instances = [agent({ written5M: 100 }), agent({ written5M: 500, checkingIn: false })]
    expect(liveTraffic(response(instances)).rate).toBe(20)
  })
  it("reports zero when every count is zero", () => {
    expect(liveTraffic(response([agent({ written5M: 0 })])).rate).toBe(0)
  })
  it("drops a head row whose heartbeat is older than 180 seconds", () => {
    const stale = agent({ written5M: 500, isSelf: true, lastSeen: at(28, 0) })
    const edge = agent({ written5M: 100, isSelf: true, lastSeen: at(28, 20) })
    expect(liveTraffic(response([stale, agent({ written5M: 100 })])).rate).toBe(20)
    expect(liveTraffic(response([edge])).rate).toBe(20)
  })
  it("keeps today's rate when checkedAt does not parse", () => {
    const old = agent({ written5M: 100, lastSeen: at(0) })
    expect(liveTraffic(response([old, agent({ written5M: 50 })], "nope")).rate).toBe(30)
  })
  it("is what requestsPerMinute returns", () => {
    expect(requestsPerMinute(response([agent({ written5M: 100 })]))).toBe(20)
    expect(requestsPerMinute(undefined)).toBeNull()
  })
})

describe("liveTraffic series", () => {
  it("sums instances minute by minute", () => {
    const instances = [
      agent({ perMinute: [1, 2, 3], until: at(31) }),
      agent({ perMinute: [10, 20, 30], until: at(31) }),
    ]
    expect(liveTraffic(response(instances)).series).toEqual({
      values: [11, 22, 33],
      minutes: 3,
      low: 11,
      high: 33,
    })
  })
  it("ends at the earliest end and clips to 30 minutes", () => {
    const instances = [
      agent({ perMinute: counting(1, 32), until: at(31) }),
      agent({ perMinute: counting(100, 32), until: at(30) }),
    ]
    const series = liveTraffic(response(instances)).series
    expect(series?.minutes).toBe(30)
    expect(series?.values[0]).toBe(2 + 102)
    expect(series?.values.at(-1)).toBe(31 + 131)
  })
  it("starts at the latest first minute", () => {
    const instances = [
      agent({ perMinute: counting(1, 32), until: at(31) }),
      agent({ perMinute: [5, 5], until: at(31) }),
    ]
    expect(liveTraffic(response(instances)).series?.values).toEqual([31 + 5, 32 + 5])
  })
  it("shows the newest 30 of 32 minutes", () => {
    const series = liveTraffic(
      response([agent({ perMinute: counting(1, 32), until: at(31) })]),
    ).series
    expect(series?.values).toEqual(counting(3, 30))
  })
  it.each([
    ["no series", agent({})],
    ["an empty series", agent({ perMinute: [], until: at(31) })],
    ["no end", agent({ perMinute: [1, 2], until: null })],
    ["an end that does not parse", agent({ perMinute: [1, 2], until: "nope" })],
    ["a stale end", agent({ perMinute: [1, 2], until: at(27) })],
    ["an end in the future", agent({ perMinute: [1, 2], until: at(33) })],
    ["a single point", agent({ perMinute: [4], until: at(31) })],
  ])("is null when a contributor has %s, and the rate stays", (_name, odd) => {
    const traffic = liveTraffic(response([agent({ perMinute: [1, 2], until: at(31) }), odd]))
    expect(traffic.series).toBeNull()
    expect(traffic.rate).toBe(20)
  })
  it("allows ends from three minutes back to one minute ahead", () => {
    const traffic = liveTraffic(
      response([
        agent({ perMinute: counting(1, 10), until: at(28) }),
        agent({ perMinute: counting(1, 10), until: at(32) }),
      ]),
    )
    expect(traffic.series?.minutes).toBe(6)
  })
  it("is null when checkedAt does not parse", () => {
    const traffic = liveTraffic(response([agent({ perMinute: [1, 2], until: at(31) })], "nope"))
    expect(traffic.series).toBeNull()
    expect(traffic.rate).toBe(10)
  })
  it("ignores instances that are not checking in", () => {
    const traffic = liveTraffic(
      response([
        agent({ perMinute: [1, 2], until: at(31) }),
        agent({ checkingIn: false, perMinute: [], until: null }),
      ]),
    )
    expect(traffic.series?.values).toEqual([1, 2])
    expect(traffic.rate).toBe(10)
  })
})

describe("footerTraffic", () => {
  const withRate: LiveTraffic = { rate: 64, series: null }
  const noRate: LiveTraffic = { rate: null, series: null }
  const footerStates: SidebarIngestionVariant[] = ["running", "disabled", "inactive"]
  const problems: SidebarIngestionVariant[] = ["degraded", "attention", "offline"]

  it("shows nothing before health is known", () => {
    expect(footerTraffic("running", false, withRate)).toBe("none")
  })
  it.each(problems)("leaves %s to the problem row", (variant) => {
    expect(footerTraffic(variant, true, withRate)).toBe("none")
  })
  it.each(footerStates)("shows the card for %s with a rate", (variant) => {
    expect(footerTraffic(variant, true, withRate)).toBe("card")
    expect(footerTraffic(variant, true, noRate)).toBe("none")
  })
})

describe("liveTrafficDescription", () => {
  it("reads the rate and the chart range", () => {
    const traffic = { rate: 64, series: { values: [], minutes: 30, low: 52, high: 71 } }
    expect(liveTrafficDescription(traffic)).toBe(
      "Live traffic: 64 requests a minute over the last 5 minutes, from every server that reports in." +
        " Over the last 30 minutes it ranged from 52 to 71 a minute.",
    )
  })
  it("reads a trickle and a single request", () => {
    expect(liveTrafficDescription({ rate: 0.4, series: null })).toBe(
      "Live traffic: less than 1 request a minute over the last 5 minutes, from every server that reports in.",
    )
    expect(liveTrafficDescription({ rate: 1, series: null })).toContain(": 1 request a minute")
    expect(liveTrafficDescription({ rate: 0, series: null })).toContain(": 0 requests a minute")
  })
  it("writes full numbers", () => {
    expect(liveTrafficDescription({ rate: 1240, series: null })).toContain(
      `${formatNumber(1240)} requests a minute`,
    )
  })
})

describe("formatRateValue", () => {
  it("is the number without the unit", () => {
    expect(formatRateValue(64.4)).toBe("64")
    expect(formatRateValue(0.3)).toBe("<1")
    expect(formatRateValue(0)).toBe("0")
    expect(formatRateValue(1240)).toBe("1.2K")
  })
})

describe("formatRequestRate", () => {
  it("rounds to whole requests", () => {
    expect(formatRequestRate(23.4)).toBe("23 req/min")
    expect(formatRequestRate(0)).toBe("0 req/min")
  })
  it("keeps a trickle visible", () => {
    expect(formatRequestRate(0.2)).toBe("<1 req/min")
  })
  it("compacts large rates", () => {
    expect(formatRequestRate(1240)).toBe("1.2K req/min")
  })
})

describe("formatNavCount", () => {
  it("compacts counts over a thousand", () => {
    expect(formatNavCount(14)).toBe("14")
    expect(formatNavCount(15234)).toBe("15.2K")
  })
})

describe("ingestionInFooter", () => {
  it("moves problems up and keeps the rest in the footer", () => {
    expect(ingestionInFooter("running")).toBe(true)
    expect(ingestionInFooter("disabled")).toBe(true)
    expect(ingestionInFooter("inactive")).toBe(true)
    expect(ingestionInFooter("degraded")).toBe(false)
    expect(ingestionInFooter("attention")).toBe(false)
    expect(ingestionInFooter("offline")).toBe(false)
  })
})

describe("newProblemsCount", () => {
  it("is undefined without new problems or while the poll fails", () => {
    expect(newProblemsCount(null)).toBeUndefined()
    expect(newProblemsCount(0)).toBeUndefined()
  })
  it("names one problem or many", () => {
    expect(newProblemsCount(1)).toEqual({ value: 1, label: "problem needing attention" })
    expect(newProblemsCount(1234)).toEqual({ value: 1234, label: "problems needing attention" })
  })
})

describe("navCountText", () => {
  it("writes the full number with its label, as the screen reader hears it", () => {
    expect(navCountText({ value: 1234, label: "new problems" })).toBe(
      `${formatNumber(1234)} new problems`,
    )
  })
})
