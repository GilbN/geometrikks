import { expect, it } from "vite-plus/test"
import { emptySelection, retainPage, toggleRow } from "./row-selection"

const page = [7, 3, 2, 9, 4]

it("applies the target's next state in either direction, including both ends", () => {
  const start = toggleRow(emptySelection, page, 9, false)
  const up = toggleRow(start, page, 3, true)
  expect(up.keys).toEqual(new Set([3, 2, 9]))
  expect(toggleRow(up, page, 2, true)).toEqual({ keys: new Set([9]), anchor: 2 })
})

it("forgets a missing anchor and never restores a removed row", () => {
  const selected = toggleRow(toggleRow(emptySelection, page, 7, false), page, 3, false)
  const current = retainPage(selected, [7, 2, 9, 4])
  expect(toggleRow(current, page, 4, true).keys).toEqual(new Set([7, 4]))
  expect(retainPage(current, [])).toEqual(emptySelection)
})
