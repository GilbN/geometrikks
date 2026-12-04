import { describe, expect, it } from "vite-plus/test"

import {
  clientPlace,
  lineWord,
  linesText,
  problemRowLabel,
  rangeLinesText,
  requestText,
  dockedProblemKey,
  problemLinkStale,
} from "./line-record"

describe("rangeLinesText", () => {
  it("names a rolling range by its length", () => {
    expect(rangeLinesText(214, "7d")).toBe("214 lines in 7 days")
  })

  it("says the last hour for a one-unit range", () => {
    expect(rangeLinesText(1, "1h")).toBe("1 line in the last hour")
  })

  it("names a calendar range without in", () => {
    expect(rangeLinesText(3, "today")).toBe("3 lines today")
    expect(rangeLinesText(3, "last_week")).toBe("3 lines last week")
  })

  it("says in range for a custom range", () => {
    expect(rangeLinesText(1200, "custom")).toBe("1,200 lines in range")
  })
})

describe("linesText", () => {
  it("counts lines with a plural", () => {
    expect(linesText(1)).toBe("1 line")
    expect(linesText(0)).toBe("0 lines")
    expect(linesText(1234)).toBe("1,234 lines")
  })
})

describe("lineWord", () => {
  it("is singular only for one line", () => {
    expect(lineWord(1)).toBe("line")
    expect(lineWord(0)).toBe("lines")
    expect(lineWord(2)).toBe("lines")
  })
})

describe("problemRowLabel", () => {
  it("names the level, the signature and the line count", () => {
    expect(problemRowLabel({ level: "error", signature: "upstream timed out", lines: 1 })).toBe(
      "error problem, upstream timed out, 1 line",
    )
    expect(problemRowLabel({ level: "crit", signature: "x", lines: 1200 })).toBe(
      "crit problem, x, 1,200 lines",
    )
  })
})

describe("requestText", () => {
  it("joins the method and the path", () => {
    expect(requestText({ method: "GET", url: "/favicon.ico" })).toBe("GET /favicon.ico")
  })

  it("keeps whichever part nginx wrote", () => {
    expect(requestText({ method: null, url: "/x" })).toBe("/x")
    expect(requestText({ method: "POST", url: null })).toBe("POST")
  })

  it("has nothing without either", () => {
    expect(requestText({ method: null, url: null })).toBeNull()
  })
})

describe("clientPlace", () => {
  const none = {
    city: null,
    countryName: null,
    autonomousSystemNumber: null,
    autonomousSystemOrganization: null,
  }

  it("gives the city, the country and the network", () => {
    expect(
      clientPlace({
        city: "Boxford",
        countryName: "United Kingdom",
        autonomousSystemNumber: 64500,
        autonomousSystemOrganization: "Example Net",
      }),
    ).toBe("Boxford, United Kingdom · AS64500 Example Net")
  })

  it("leaves out what GeoIP did not know", () => {
    expect(clientPlace({ ...none, countryName: "Sweden" })).toBe("Sweden")
    expect(clientPlace({ ...none, autonomousSystemNumber: 64500 })).toBe("AS64500")
  })

  it("has nothing without any of them", () => {
    expect(clientPlace(none)).toBeNull()
  })
})

describe("problemLinkStale", () => {
  it("holds the link while the first count is on its way", () => {
    expect(problemLinkStale({ data: undefined, isFetching: true, isPlaceholderData: false })).toBe(
      true,
    )
  })

  it("holds the link while the count is from the previous range", () => {
    expect(
      problemLinkStale({ data: { lines: 4 }, isFetching: true, isPlaceholderData: true }),
    ).toBe(true)
  })

  it("frees the link once a count answers, or when the request gave up", () => {
    expect(
      problemLinkStale({ data: { lines: 4 }, isFetching: false, isPlaceholderData: false }),
    ).toBe(false)
    expect(
      problemLinkStale({ data: { lines: 4 }, isFetching: true, isPlaceholderData: false }),
    ).toBe(false)
    expect(problemLinkStale({ data: undefined, isFetching: false, isPlaceholderData: false })).toBe(
      false,
    )
  })
})

describe("dockedProblemKey", () => {
  const rows = [
    { id: 7, problemKey: "p-seven" },
    { id: 8, problemKey: "p-eight" },
  ]

  it("takes the key from the table row before the record answers", () => {
    expect(dockedProblemKey(undefined, rows, 8)).toBe("p-eight")
  })

  it("prefers the record's key once it answers", () => {
    expect(dockedProblemKey({ problem: { key: "p-record" } }, rows, 8)).toBe("p-record")
  })

  it("has no key for a line off the page or with nothing docked", () => {
    expect(dockedProblemKey(undefined, rows, 9)).toBeNull()
    expect(dockedProblemKey(undefined, rows, null)).toBeNull()
  })
})
