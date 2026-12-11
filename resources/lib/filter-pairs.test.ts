import { expect, test } from "vite-plus/test"
import { addToPair, setDisjointPair, stripOverlap } from "@/lib/filter-pairs"

test("setDisjointPair drops the written values from the other side", () => {
  expect(setDisjointPair(["a"], ["b", "c"], "include", ["a", "b"])).toEqual([["a", "b"], ["c"]])
  expect(setDisjointPair(["a", "b"], ["c"], "exclude", ["c", "a"])).toEqual([["b"], ["c", "a"]])
})

test("stripOverlap removes picked values and returns undefined when none are left", () => {
  expect(stripOverlap(["a", "b"], ["a"])).toEqual(["b"])
  expect(stripOverlap(["a"], ["a"])).toBeUndefined()
  expect(stripOverlap(undefined, ["a"])).toBeUndefined()
  expect(stripOverlap(["a"], undefined)).toEqual(["a"])
})

test("addToPair moves a value across", () => {
  expect(addToPair(["NO"], ["SE"], "include", "SE")).toEqual([["NO", "SE"], []])
  expect(addToPair(["NO"], ["SE"], "exclude", "NO")).toEqual([[], ["SE", "NO"]])
})

test("addToPair adds a value neither side holds and leaves the other side alone", () => {
  const include = ["NO"]
  const exclude = ["SE"]
  const [nextInclude, nextExclude] = addToPair(include, exclude, "include", "DK")
  expect(nextInclude).toEqual(["NO", "DK"])
  expect(nextExclude).toBe(exclude)
})

test.each(["include", "exclude"] as const)(
  "addToPair keeps identity when the %s side already holds the value",
  (mode) => {
    const include = ["NO"]
    const exclude = ["SE"]
    const [nextInclude, nextExclude] = addToPair(
      include,
      exclude,
      mode,
      mode === "include" ? "NO" : "SE",
    )
    expect(nextInclude).toBe(include)
    expect(nextExclude).toBe(exclude)
  },
)

test("addToPair clears an overlap a link brought in", () => {
  expect(addToPair(["NO"], ["NO"], "include", "NO")).toEqual([["NO"], []])
})

test("addToPair takes only the added value off the other side", () => {
  const both = ["NO", "SE"]
  expect(addToPair(both, ["NO", "SE"], "include", "NO")).toEqual([both, ["SE"]])
  expect(addToPair(["NO", "SE"], both, "exclude", "DK")).toEqual([
    ["NO", "SE"],
    ["NO", "SE", "DK"],
  ])
})
