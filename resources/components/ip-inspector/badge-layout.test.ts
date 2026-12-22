import { expect, test } from "vite-plus/test"
import { badgeLayout } from "./badge-layout"

const pack = (widths: number[][]) =>
  badgeLayout(
    widths.map(([full, short = full]) => ({ full, short })),
    300,
    6,
    72,
    46,
  )
test("full badges get both rows before the toggle takes any space", () => {
  expect(pack([[160], [134], [300]])).toBeNull()
  expect(pack([[410, 120]])).toBeNull()
})
test("keeps the longest ranked prefix and reserves space for the count", () => {
  expect(pack([[350, 144], [320, 135], [120, 68], [155], [120]])).toEqual({
    count: 4,
    short: [0, 1, 2],
    compact: true,
  })
  expect(pack([[144, 90], [145, 110], [180, 90], [180]])).toEqual({
    count: 3,
    short: [],
    compact: false,
  })
})
