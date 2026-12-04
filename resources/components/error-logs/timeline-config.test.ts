import { describe, expect, it } from "vite-plus/test"

import { problemMarkers } from "./timeline-config"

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
