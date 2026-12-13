import { describe, expect, it } from "vite-plus/test"

import {
  ERROR_PROBLEMS_TIMELINE_CONFIG,
  ERROR_TIMELINE_CONFIG,
  errorTimelines,
  problemTimelines,
  levelColor,
  problemMarkers,
} from "./timeline-config"

describe("problemMarkers", () => {
  it("marks each new problem by its key, at its first line, named after its signature", () => {
    expect(
      problemMarkers([
        {
          problemKey: "a1b2",
          signature: "upstream sent too big header while reading response header from upstream",
          timestamp: "2026-12-01T06:25:00+00:00",
          lines: 214,
        },
      ]),
    ).toEqual([
      {
        id: "a1b2",
        timestamp: "2026-12-01T06:25:00+00:00",
        label: "New: upstream sent too big header while reading response header from upstream",
      },
    ])
  })

  it("has none without a timeline", () => {
    expect(problemMarkers(undefined)).toEqual([])
  })
})

describe("levelColor", () => {
  it("reads each level's color from the timeline config", () => {
    for (const level of ERROR_TIMELINE_CONFIG.keys)
      expect(levelColor(level)).toBe(ERROR_TIMELINE_CONFIG.chartConfig[level].color)
  })

  it("draws notice and info apart from error", () => {
    expect(levelColor("notice")).not.toBe(levelColor("error"))
    expect(levelColor("info")).not.toBe(levelColor("error"))
  })

  it("falls back to the muted color for a level it does not know", () => {
    expect(levelColor("verbose")).toBe("var(--muted-foreground)")
  })
})

it("uses solid levels in Standard and distinct patterns in Colorblind friendly on both tabs", () => {
  for (const timelines of [errorTimelines, problemTimelines]) {
    const { standard, colorblind } = timelines
    expect(standard.keys.every((level) => standard.marks[level].pattern === "solid")).toBe(true)
    expect(new Set(colorblind.keys.map((level) => colorblind.marks[level].pattern)).size).toBe(
      colorblind.keys.length,
    )
  }
})

describe("ERROR_TIMELINE_CONFIG", () => {
  it("draws no new-problem markers on the Lines timeline", () => {
    expect(ERROR_TIMELINE_CONFIG.toMarkers).toBeUndefined()
    expect(ERROR_TIMELINE_CONFIG.markerNoun).toBeUndefined()
  })
})

describe("ERROR_PROBLEMS_TIMELINE_CONFIG.toMarkers", () => {
  it("reads the markers from the response it draws the bars from", () => {
    const toMarkers = ERROR_PROBLEMS_TIMELINE_CONFIG.toMarkers
    expect(toMarkers).toBeDefined()
    expect(ERROR_PROBLEMS_TIMELINE_CONFIG.markerNoun).toBe("new problems")
    const response = {
      granularity: "hourly",
      startDate: "2026-12-01T00:00:00+00:00",
      endDate: "2026-12-01T12:00:00+00:00",
      buckets: [],
      markers: [
        {
          problemKey: "c3d4",
          signature: "connect() failed",
          timestamp: "2026-12-01T06:00:00+00:00",
          lines: 3,
        },
      ],
    }
    expect(toMarkers?.(response as Parameters<NonNullable<typeof toMarkers>>[0])).toEqual([
      { id: "c3d4", timestamp: "2026-12-01T06:00:00+00:00", label: "New: connect() failed" },
    ])
  })

  it("draws the same series as the Lines timeline", () => {
    expect(ERROR_PROBLEMS_TIMELINE_CONFIG.keys).toBe(ERROR_TIMELINE_CONFIG.keys)
    expect(ERROR_PROBLEMS_TIMELINE_CONFIG.chartConfig).toBe(ERROR_TIMELINE_CONFIG.chartConfig)
    expect(ERROR_PROBLEMS_TIMELINE_CONFIG.toRows).toBe(ERROR_TIMELINE_CONFIG.toRows)
  })
})
