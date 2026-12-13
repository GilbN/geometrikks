import { describe, expect, it } from "vite-plus/test"

import { levelCardClass } from "./level-badge"

describe("levelCardClass", () => {
  it("uses the error tone for the severe levels", () => {
    for (const level of ["emerg", "alert", "crit", "error"])
      expect(levelCardClass(level)).toContain("--data-error")
  })

  it("uses the warning tone for warn", () => {
    expect(levelCardClass("warn")).toContain("--data-warning")
  })

  it("leaves the plain card for the quiet levels", () => {
    expect(levelCardClass("notice")).toBe("")
    expect(levelCardClass("info")).toBe("")
  })
})
