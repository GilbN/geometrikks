import { describe, expect, it } from "vite-plus/test"

import { formatRowTime } from "@/lib/row-time"
import {
  firstSeenText,
  firstWithMore,
  lastSeenText,
  PROBLEM_COLUMNS,
  PROBLEM_VIEW_FIELDS,
  problemColumns,
  problemTableMinRem,
  upstreamLabel,
} from "./columns"

const ALL_KEYS = PROBLEM_COLUMNS.map((column) => column.key)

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

  it("shows every column by default", () => {
    expect(PROBLEM_COLUMNS.every((column) => column.defaultVisible)).toBe(true)
  })

  it("offers every column but Problem in the View menu", () => {
    expect(PROBLEM_VIEW_FIELDS.map((field) => field.key)).toEqual(ALL_KEYS.slice(1))
  })
})

describe("problemColumns", () => {
  const visible = new Set<string>(ALL_KEYS)
  const keys = (options: Parameters<typeof problemColumns>[0]) =>
    problemColumns(options).map((column) => column.key)

  it("keeps all eight on a narrow table with nothing docked", () => {
    expect(keys({ visible, docked: false, cramped: true })).toEqual(ALL_KEYS)
  })

  it("keeps problem, trend, lines and last seen beside a docked record on a narrow table", () => {
    expect(keys({ visible, docked: true, cramped: true })).toEqual([
      "problem",
      "trend",
      "lines",
      "lastSeen",
    ])
  })

  it("keeps all eight beside a docked record when the table has the room", () => {
    expect(keys({ visible, docked: true, cramped: false })).toEqual(ALL_KEYS)
  })

  it("leaves out the columns the user hid, but never Problem", () => {
    const shown = new Set(["trend", "lines", "hosts", "lastSeen"])
    expect(keys({ visible: shown, docked: false, cramped: false })).toEqual([
      "problem",
      "trend",
      "lines",
      "hosts",
      "lastSeen",
    ])
  })
})

describe("problemTableMinRem", () => {
  const visible = new Set<string>(ALL_KEYS)

  it("keeps the Problem column readable with all eight columns", () => {
    expect(problemTableMinRem(problemColumns({ visible, docked: false, cramped: false }))).toBe(
      88.5,
    )
  })

  it("shrinks when the user hides secondary columns", () => {
    const shown = new Set(["trend", "lines", "lastSeen"])
    expect(
      problemTableMinRem(problemColumns({ visible: shown, docked: false, cramped: false })),
    ).toBe(53.5)
    const withoutHosts = new Set(ALL_KEYS.filter((key) => key !== "hosts"))
    expect(
      problemTableMinRem(problemColumns({ visible: withoutHosts, docked: false, cramped: false })),
    ).toBe(76.5)
  })

  it("fits the four columns beside a docked record", () => {
    expect(problemTableMinRem(problemColumns({ visible, docked: true, cramped: true }))).toBe(53.5)
  })

  it("gives the Problem column the most room", () => {
    const problem = PROBLEM_COLUMNS.find((column) => column.key === "problem")
    expect(problem?.minRem).toBe(32)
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
    const firstSeen = "2026-12-01T06:25:00Z"
    expect(firstSeenText(firstSeen, rangeStart, "short24", now)).toBe(
      formatRowTime(firstSeen, { now, seconds: false, format: "short24" }),
    )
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
