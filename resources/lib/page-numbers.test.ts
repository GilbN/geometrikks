import { describe, expect, it } from "vite-plus/test"
import { pageNumbers } from "./page-numbers"

describe("pageNumbers", () => {
  it.each([
    { page: 1, count: 1, siblings: 1, shown: [1] },
    { page: 4, count: 7, siblings: 1, shown: [1, 2, 3, 4, 5, 6, 7] },
    { page: 4, count: 120, siblings: 1, shown: [1, 2, 3, 4, 5, "gap-end", 120] },
    { page: 5, count: 120, siblings: 1, shown: [1, "gap-start", 4, 5, 6, "gap-end", 120] },
    { page: 116, count: 120, siblings: 1, shown: [1, "gap-start", 115, 116, 117, "gap-end", 120] },
    { page: 117, count: 120, siblings: 1, shown: [1, "gap-start", 116, 117, 118, 119, 120] },
    { page: 3, count: 120, siblings: 0, shown: [1, 2, 3, "gap-end", 120] },
    { page: 6, count: 120, siblings: 0, shown: [1, "gap-start", 6, "gap-end", 120] },
    { page: 118, count: 120, siblings: 0, shown: [1, "gap-start", 118, 119, 120] },
    // Rows can expire under an open page, before the table moves to the new last one.
    { page: 130, count: 120, siblings: 0, shown: [1, "gap-start", 118, 119, 120] },
  ] as const)(
    "page $page of $count with $siblings siblings",
    ({ page, count, siblings, shown }) => {
      expect(pageNumbers(page, count, siblings)).toEqual(shown)
    },
  )

  it.each([0, 1] as const)("keeps its length on every page with %i siblings", (siblings) => {
    const lengths = Array.from({ length: 20 }, (_, i) => pageNumbers(i + 1, 20, siblings).length)
    expect(new Set(lengths)).toEqual(new Set([5 + 2 * siblings]))
  })
})
