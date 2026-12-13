import { describe, expect, it } from "vite-plus/test"
import { statusBadgeClass } from "./status-badge"

describe("HTTP status chip", () => {
  for (const code of [200, 299, 300, 399, 400, 499, 500, 599]) {
    it(`colors ${code} by response class`, () => {
      expect(statusBadgeClass(code)).toContain(
        `text-(color:--status-${Math.floor(code / 100)}xx-text)`,
      )
    })
  }
  it("keeps other and missing responses neutral", () => {
    for (const code of [null, undefined, 0, 101, 199, 399.5, 600, NaN])
      expect(statusBadgeClass(code)).toContain("--status-neutral")
  })
})
