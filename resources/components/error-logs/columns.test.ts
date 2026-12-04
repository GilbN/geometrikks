import { describe, expect, it } from "vite-plus/test"

import {
  firstSeenText,
  firstWithMore,
  lastSeenText,
  PROBLEM_COLUMNS,
  problemColumns,
  upstreamLabel,
} from "./columns"

describe("problem columns", () => {
  it("has the spec's columns in order", () => {
    expect(PROBLEM_COLUMNS.map((column) => column.key)).toEqual([
      "problem",
      "trend",
      "lines",
      "clients",
      "hosts",
      "upstream",
      "firstSeen",
      "lastSeen",
    ])
  })

  it("sorts by lines and by last seen only", () => {
    expect(
      PROBLEM_COLUMNS.filter((column) => column.sort).map((column) => [column.key, column.sort]),
    ).toEqual([
      ["lines", "lines"],
      ["lastSeen", "lastSeen"],
    ])
  })

  it("keeps problem, trend, lines and last seen beside a docked record", () => {
    expect(problemColumns(false).map((column) => column.key)).toEqual([
      "problem",
      "trend",
      "lines",
      "lastSeen",
    ])
    expect(problemColumns(true)).toEqual(PROBLEM_COLUMNS)
  })
})

describe("firstSeenText", () => {
  const rangeStart = Date.parse("2026-11-27T00:00:00Z")
  const now = new Date("2026-12-03T21:43:00Z")

  it("says before this range when the problem started earlier", () => {
    expect(firstSeenText("2026-11-26T23:59:59Z", rangeStart, "short24", now)).toBe(
      "before this range",
    )
  })

  it("gives the day and time when the problem started inside the range", () => {
    const text = firstSeenText("2026-12-01T06:25:00Z", rangeStart, "short24", now)
    expect(text).not.toBe("before this range")
    expect(text).toMatch(/Dec 1 \d\d:25/)
  })
})

describe("lastSeenText", () => {
  const now = Date.parse("2026-12-03T21:43:00Z")
  const ago = (ms: number) => new Date(now - ms).toISOString()

  it("reads just now under a minute", () => {
    expect(lastSeenText(ago(30_000), now)).toBe("just now")
  })

  it("counts minutes under an hour", () => {
    expect(lastSeenText(ago(12 * 60_000), now)).toBe("12 min ago")
  })

  it("counts hours under two days", () => {
    expect(lastSeenText(ago(33 * 3_600_000), now)).toBe("33 h ago")
  })

  it("counts days after that", () => {
    expect(lastSeenText(ago(5 * 86_400_000), now)).toBe("5 days ago")
  })

  it("never reads a time in the future as ago", () => {
    expect(lastSeenText(new Date(now + 5_000).toISOString(), now)).toBe("just now")
  })
})

describe("firstWithMore", () => {
  it("gives the top value and how many others there are", () => {
    expect(firstWithMore([{ value: "example.com", lines: 9 }], 4)).toEqual({
      first: "example.com",
      more: 3,
    })
  })

  it("has no value without any", () => {
    expect(firstWithMore([], 0)).toEqual({ first: null, more: 0 })
  })
})

describe("upstreamLabel", () => {
  it("drops the scheme", () => {
    expect(upstreamLabel("http://127.0.0.1:8051")).toBe("127.0.0.1:8051")
    expect(upstreamLabel("https://[2001:db8::5]:443")).toBe("[2001:db8::5]:443")
  })

  it("keeps a value without a scheme", () => {
    expect(upstreamLabel("nextcloud")).toBe("nextcloud")
  })
})
