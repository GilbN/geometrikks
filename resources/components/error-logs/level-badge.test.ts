import { describe, expect, it } from "vite-plus/test"

import { levelCardClass } from "./level-badge"

describe("levelCardClass", () => {
  it("tints a card red for the severe levels", () => {
    for (const level of ["emerg", "alert", "crit", "error"])
      expect(levelCardClass(level)).toContain("border-red-500/30")
  })

  it("tints a card amber for warn", () => {
    expect(levelCardClass("warn")).toContain("border-amber-500/30")
  })

  it("leaves the plain card for the quiet levels", () => {
    expect(levelCardClass("notice")).toBe("")
    expect(levelCardClass("info")).toBe("")
  })
})
