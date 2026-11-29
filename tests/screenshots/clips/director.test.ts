import { expect, test } from "vite-plus/test"
import type { Page } from "@playwright/test"
import { mergeHistory, type StoredReport } from "../routes"
import { Director, easeInOut, glideMs } from "./director"

test("glide time grows with distance and stays between 400 and 700 ms", () => {
  expect(glideMs(0)).toBe(400)
  expect(glideMs(300)).toBe(450)
  expect(glideMs(5000)).toBe(700)
})

test("the glide eases in and out", () => {
  expect(easeInOut(0)).toBe(0)
  expect(easeInOut(1)).toBe(1)
  expect(easeInOut(0.5)).toBeCloseTo(0.5)
  expect(easeInOut(0.1)).toBeLessThan(0.1)
  expect(easeInOut(0.9)).toBeGreaterThan(0.9)
})

test("chapters record the time since the screencast started", () => {
  let now = 1000
  const director = new Director({} as Page, "mouse", () => now)
  director.start(1000)
  director.chapter("Overview")
  now = 1001.5
  director.chapter("Map")
  expect(director.chapters()).toEqual([
    { label: "Overview", start: 0 },
    { label: "Map", start: 1.5 },
  ])
})

const report = (ipAddress: string): StoredReport => ({
  id: "00000000-0000-4000-8000-000000000000",
  ipAddress,
  categories: [21],
  comment: "probes",
  attackTime: "2026-11-29T10:00:00Z",
  status: "sent",
  reportedAt: "2026-11-29T10:05:00Z",
  abuseConfidenceScore: 100,
  reporterKind: "user",
  reporterName: "admin",
})

test("sent reports come first in the history answer and follow its search", () => {
  const app = { items: [report("198.51.100.14")], total: 1, limit: 20, offset: 0 }
  const merged = mergeHistory([report("185.220.101.7")], app, null)
  expect(merged.items.map((row) => row.ipAddress)).toEqual(["185.220.101.7", "198.51.100.14"])
  expect(merged.total).toBe(2)
  expect(
    mergeHistory([report("185.220.101.7")], app, "198.51").items.map((row) => row.ipAddress),
  ).toEqual(["198.51.100.14"])
})

test("the browser accepts a report only for the clip's attackers", async () => {
  const { SentReports } = await import("../routes")
  const sent = new SentReports(["185.220.101.7", "185.220.101.8"])
  expect(sent.accepts(["185.220.101.7"])).toBe(true)
  expect(sent.accepts(["185.220.101.7", "198.51.100.14"])).toBe(false)
  expect(sent.accepts([])).toBe(false)
})
