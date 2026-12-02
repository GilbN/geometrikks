import { describe, expect, it } from "vite-plus/test"
import { accessLogsSearchSchema } from "@/lib/access-logs-search"
import {
  alertRecord,
  decisionLookupRecord,
  foundSearch,
  geoRecord,
  geoRowCountedForRecord,
  lineRecord,
  parseAlertRecord,
  parseDecisionAlert,
  parseGeoRecord,
  parseLineRecord,
} from "@/lib/record-search"

const AT = "2026-11-28T11:45:11.123456Z"

describe("line records", () => {
  it("round-trips an id and a time", () => {
    expect(parseLineRecord(lineRecord({ id: 32260, at: AT }))).toEqual({ id: 32260, at: AT })
  })

  it("needs a positive whole id and a readable time", () => {
    expect(parseLineRecord({ record: "0", at: AT })).toBeNull()
    expect(parseLineRecord({ record: "12a", at: AT })).toBeNull()
    expect(parseLineRecord({ record: "12" })).toBeNull()
    expect(parseLineRecord({ record: "12", at: "yesterday" })).toBeNull()
    expect(parseLineRecord({ record: "99999999999999999999", at: AT })).toBeNull()
  })
})

describe("geo records", () => {
  const key = { locationId: 41, ip: "2a0d:d485:fced::9f", from: "2026-11-21T00:00:00.000Z", to: AT }

  it("round-trips a location, an IPv6 address and a range", () => {
    const search = geoRecord(key)
    expect(search).toEqual({ record: `41@${key.ip}`, at: `${key.from}/${AT}` })
    expect(parseGeoRecord(search)).toEqual(key)
  })

  it("refuses a record without a location, an IP or both ends of the range", () => {
    expect(parseGeoRecord({ record: "@1.2.3.4", at: `${key.from}/${AT}` })).toBeNull()
    expect(parseGeoRecord({ record: "41@", at: `${key.from}/${AT}` })).toBeNull()
    expect(parseGeoRecord({ record: "41@1.2.3.4", at: key.from })).toBeNull()
    expect(parseGeoRecord({ record: "41@1.2.3.4", at: `${key.from}/${AT}/x` })).toBeNull()
    expect(
      parseGeoRecord({ record: `99999999999999999999@1.2.3.4`, at: `${key.from}/${AT}` }),
    ).toBeNull()
  })
})

describe("alert records", () => {
  it("round-trips an id and carries no time", () => {
    expect(alertRecord(14)).toEqual({ record: 14, at: undefined })
    expect(parseAlertRecord({ record: 14 })).toBe(14)
    expect(parseAlertRecord({ record: "14" })).toBe(14)
    expect(parseAlertRecord({ record: "-1" })).toBeNull()
  })
})

describe("page search", () => {
  it("keeps a numeric or text record and drops anything else", () => {
    expect(accessLogsSearchSchema.parse({ record: 5, at: AT })).toMatchObject({ record: 5, at: AT })
    expect(accessLogsSearchSchema.parse({ record: "41@1.2.3.4" })).toMatchObject({
      record: "41@1.2.3.4",
    })
    expect(accessLogsSearchSchema.parse({ record: [5] })).toMatchObject({ record: undefined })
  })

  it("keeps a decision lookup and drops an empty IP", () => {
    expect(accessLogsSearchSchema.parse({ decision: 7, decisionIp: "198.51.100.7" })).toMatchObject(
      { decision: 7, decisionIp: "198.51.100.7" },
    )
    expect(accessLogsSearchSchema.parse({ decision: 7, decisionIp: "" })).toMatchObject({
      decisionIp: undefined,
    })
  })
})

describe("decision alerts", () => {
  const ip = "198.51.100.7"

  it("reads a lookup, a found alert with or without its hint, and nothing else", () => {
    expect(parseDecisionAlert({ decision: 7, decisionIp: ip })).toEqual({
      kind: "lookup",
      decisionId: 7,
      ip,
    })
    expect(parseDecisionAlert({ record: 21, decision: 7 })).toEqual({
      kind: "alert",
      alertId: 21,
      decisionId: 7,
    })
    expect(parseDecisionAlert({ record: 21 })).toEqual({
      kind: "alert",
      alertId: 21,
      decisionId: null,
    })
    for (const bad of [
      { decision: "abc", decisionIp: ip },
      { decision: 7, decisionIp: undefined },
      { decision: 7 },
      { decision: 0, decisionIp: ip },
      {},
    ])
      expect(parseDecisionAlert(bad)).toBeNull()
  })

  it("writes a lookup that clears any record", () => {
    expect(decisionLookupRecord({ decisionId: 7, ip })).toEqual({
      record: undefined,
      at: undefined,
      decision: 7,
      decisionIp: ip,
    })
  })

  it("promotes a lookup only while the URL still holds it", () => {
    const lookup = { decisionId: 7, ip }
    expect(foundSearch({ decision: 7, decisionIp: ip }, lookup, 21)).toEqual({
      record: 21,
      at: undefined,
      decision: 7,
      decisionIp: undefined,
    })
    expect(foundSearch({}, lookup, 21)).toBeNull()
    expect(foundSearch({ decision: 8, decisionIp: "198.51.100.8" }, lookup, 21)).toBeNull()
    expect(foundSearch({ decision: 7, decisionIp: "198.51.100.9" }, lookup, 21)).toBeNull()
    expect(foundSearch({ record: 30, decision: 7, decisionIp: ip }, lookup, 21)).toBeNull()
    // A record the page can't read is no alert, so the lookup still holds.
    expect(foundSearch({ record: "abc", decision: 7, decisionIp: ip }, lookup, 21)).toMatchObject({
      record: 21,
    })
  })
})

describe("a Geo Logs row counted for a record", () => {
  const window = (from: string, to: string) => ({
    from: `2026-11-28T${from}:00.000Z`,
    to: `2026-11-28T${to}:00.000Z`,
  })
  const record = window("10:00", "12:00")
  const counted = (other: ReturnType<typeof window>, rangeKey = "7d", custom = false) =>
    geoRowCountedForRecord(record, other, null, rangeKey, custom)

  it("follows a rolling range as it moves on, and Today as it grows", () => {
    expect(counted(window("10:30", "12:30"))).toBe(true)
    expect(counted(window("10:00", "13:00"), "today")).toBe(true)
  })

  it("does not take a longer fixed range for the record's growing one", () => {
    // Opened under Today at noon, and later shown under Yesterday from the same midnight.
    expect(counted(window("10:00", "13:00"), "yesterday")).toBe(false)
  })

  it("needs a custom range to match exactly, and any range to overlap", () => {
    expect(counted(window("10:00", "12:00"), "{}", true)).toBe(true)
    expect(counted(window("11:00", "13:00"), "{}", true)).toBe(false)
    expect(counted(window("13:00", "15:00"))).toBe(false)
    expect(counted(window("08:00", "09:00"))).toBe(false)
  })

  it("keeps a record opened here while the range pick stays", () => {
    const opened = { ...record, rangeKey: "7d" }
    expect(geoRowCountedForRecord(record, window("11:00", "13:30"), opened, "7d", false)).toBe(true)
    expect(geoRowCountedForRecord(record, window("11:00", "13:30"), opened, "24h", false)).toBe(
      false,
    )
    // A short rolling range moves past the record's window and keeps its row.
    expect(geoRowCountedForRecord(record, window("13:00", "14:00"), opened, "7d", false)).toBe(true)
    // Today rolled past midnight, so the pick is the same and the windows are apart.
    const today = { ...record, rangeKey: "today" }
    expect(geoRowCountedForRecord(record, window("13:00", "14:00"), today, "today", false)).toBe(
      false,
    )
  })
})
