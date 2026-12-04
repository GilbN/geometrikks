import { describe, expect, it } from "vite-plus/test"

import {
  clientPlace,
  linesText,
  rangeLinesText,
  requestText,
  visibleProblemCount,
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

describe("visibleProblemCount", () => {
  const detail = { lines: 4, countedRange: "24h" as const, signature: "ignored" }

  it("shows the count once the problem answers", () => {
    expect(visibleProblemCount({ data: detail, isError: false })).toEqual({
      lines: 4,
      countedRange: "24h",
    })
  })

  it("shows nothing before an answer or while the request fails, even with a cached count", () => {
    expect(visibleProblemCount({ data: undefined, isError: false })).toBeNull()
    expect(visibleProblemCount({ data: detail, isError: true })).toBeNull()
  })
})
