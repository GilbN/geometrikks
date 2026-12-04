import { describe, expect, it } from "vite-plus/test"

import { formatRowTime } from "@/lib/row-time"
import {
  firstSeenText,
  firstWithMore,
  lastSeenText,
  LINE_COLUMNS,
  LINE_SORT_OPTIONS,
  LINE_VIEW_FIELDS,
  lineColumns,
  PROBLEM_COLUMNS,
  PROBLEM_VIEW_FIELDS,
  problemColumns,
  tableMinRem,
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

describe("tableMinRem on Problems", () => {
  const visible = new Set<string>(ALL_KEYS)

  it("keeps the Problem column readable with all eight columns", () => {
    expect(tableMinRem(problemColumns({ visible, docked: false, cramped: false }))).toBe(88.5)
  })

  it("shrinks when the user hides secondary columns", () => {
    const shown = new Set(["trend", "lines", "lastSeen"])
    expect(tableMinRem(problemColumns({ visible: shown, docked: false, cramped: false }))).toBe(
      53.5,
    )
    const withoutHosts = new Set(ALL_KEYS.filter((key) => key !== "hosts"))
    expect(
      tableMinRem(problemColumns({ visible: withoutHosts, docked: false, cramped: false })),
    ).toBe(76.5)
  })

  it("fits the four columns beside a docked record", () => {
    expect(tableMinRem(problemColumns({ visible, docked: true, cramped: true }))).toBe(53.5)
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

const LINE_KEYS = LINE_COLUMNS.map((column) => column.key)

describe("line columns", () => {
  it("has the spec's columns in order", () => {
    expect(LINE_KEYS).toEqual([
      "time",
      "level",
      "message",
      "request",
      "client",
      "upstream",
      "server",
    ])
  })

  it("sorts each column but Message by its API field", () => {
    expect(
      LINE_COLUMNS.filter((column) => column.sortField).map((column) => [
        column.key,
        column.sortField,
      ]),
    ).toEqual([
      ["time", "timestamp"],
      ["level", "level"],
      ["request", "host"],
      ["client", "clientIp"],
      ["upstream", "upstream"],
      ["server", "server"],
    ])
  })

  it("offers the sortable columns to the phone sort, time first", () => {
    expect(LINE_SORT_OPTIONS.map((option) => [option.field, option.kind])).toEqual([
      ["timestamp", "time"],
      ["level", "text"],
      ["host", "text"],
      ["clientIp", "text"],
      ["upstream", "text"],
      ["server", "text"],
    ])
  })

  it("offers every column but Message in the View menu", () => {
    expect(LINE_VIEW_FIELDS.map((field) => field.key)).toEqual(
      LINE_KEYS.filter((key) => key !== "message"),
    )
  })
})

describe("lineColumns", () => {
  const visible = new Set<string>(LINE_KEYS)
  const keys = (options: Parameters<typeof lineColumns>[0]) =>
    lineColumns(options).map((column) => column.key)

  it("keeps every column with nothing docked, even when the table is narrow", () => {
    expect(keys({ visible, docked: false, cramped: true })).toEqual(LINE_KEYS)
  })

  it("drops Server beside a docked record on a narrow table, as the mockup does", () => {
    expect(keys({ visible, docked: true, cramped: true })).toEqual(
      LINE_KEYS.filter((key) => key !== "server"),
    )
  })

  it("never drops Message, even when the user hid it", () => {
    expect(keys({ visible: new Set(["time"]), docked: false, cramped: false })).toEqual([
      "time",
      "message",
    ])
  })
})

describe("tableMinRem on Lines", () => {
  const visible = new Set<string>(LINE_KEYS)

  it("sums the columns on screen", () => {
    const all = lineColumns({ visible, docked: false, cramped: false })
    const docked = lineColumns({ visible, docked: true, cramped: true })
    const server = LINE_COLUMNS.find((column) => column.key === "server")!
    expect(tableMinRem(all) - tableMinRem(docked)).toBe(server.minRem)
  })

  it("keeps the Message column readable", () => {
    const message = LINE_COLUMNS.find((column) => column.key === "message")!
    expect(message.minRem).toBeGreaterThanOrEqual(16)
  })

  it("fits a 1440px window with the sidebar open and a classic scrollbar", () => {
    // The scroll box is 1152px there; a classic vertical scrollbar takes up to 17px.
    const all = lineColumns({ visible, docked: false, cramped: false })
    expect(tableMinRem(all) * 16).toBeLessThanOrEqual(1152 - 17)
  })

  it("gives Upstream and Server fixed widths, so a long value truncates instead of widening the table", () => {
    for (const key of ["upstream", "server"] as const) {
      const column = LINE_COLUMNS.find((candidate) => candidate.key === key)!
      expect(column.width).toBe(`${column.minRem}rem`)
    }
  })
})
