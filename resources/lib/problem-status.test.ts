import { describe, expect, it } from "vite-plus/test"

import type { AccessStatusMatch } from "@/lib/api"
import { statusLine, statusSegments, topStatus } from "./problem-status"

function match(status: number, count: number): AccessStatusMatch {
  return { status, count, servers: ["edge"], hosts: ["app.example.com"] }
}

describe("statusLine", () => {
  it("says every matching request got the one status", () => {
    expect(statusLine([match(502, 12)])).toBe(
      "502 on every matching request (from up to 50 recent lines)",
    )
  })

  it("lists each status with its count, most requests first", () => {
    expect(statusLine([match(504, 3), match(502, 12)])).toBe(
      "502 × 12, 504 × 3 (from up to 50 recent lines)",
    )
  })

  it("says when no request matched", () => {
    expect(statusLine([])).toBe("No matching request in Access Logs (from up to 50 recent lines)")
  })
})

describe("statusSegments", () => {
  it("splits the line into each status and the text after it", () => {
    expect(statusSegments([match(504, 3), match(502, 12)])).toEqual([
      { status: 502, after: " × 12" },
      { status: 504, after: " × 3" },
    ])
    expect(statusSegments([match(502, 12)])).toEqual([
      { status: 502, after: " on every matching request" },
    ])
  })
})

describe("topStatus", () => {
  it("picks the status with the most matched requests", () => {
    expect(topStatus([match(504, 3), match(502, 12), match(500, 1)])).toEqual(match(502, 12))
  })

  it("keeps the first of two with the same count", () => {
    expect(topStatus([match(504, 3), match(502, 3)])).toEqual(match(504, 3))
  })

  it("has none without matches", () => {
    expect(topStatus([])).toBeNull()
  })
})
