import { expect, it } from "vite-plus/test"
import { statusList, statusSelection } from "./status-filters"

it("keeps the class when both it and a code arrive in one selection", () => {
  expect(statusList(["5xx", 502, 404])).toEqual(["5xx", 404])
  expect(statusList([502, "5xx", 404])).toEqual(["5xx", 404])
})

it("keeps exclusions within a class and lets the latest conflicting choice win", () => {
  const narrowed = statusSelection({ statusCodes: [], statusCodesExclude: [503] }, ["5xx"], [503])
  expect(narrowed).toEqual({ statusCodes: ["5xx"], statusCodesExclude: [503] })
  expect(statusSelection(narrowed, ["5xx", 503], [])).toEqual({
    statusCodes: [503],
    statusCodesExclude: [],
  })
  const excluded = statusSelection(
    { statusCodes: [502, 404], statusCodesExclude: [] },
    [502, 404],
    ["5xx"],
  )
  expect(excluded).toEqual({ statusCodes: [404], statusCodesExclude: ["5xx"] })
  expect(statusSelection(excluded, [404, 502], ["5xx"])).toEqual({
    statusCodes: [404, 502],
    statusCodesExclude: [],
  })
})

it("keeps conflicting filters from a shared link when another code is removed", () => {
  const linked = { statusCodes: [502], statusCodesExclude: ["5xx" as const, 404] }
  expect(statusSelection(linked, [502], ["5xx"])).toEqual({
    statusCodes: [502],
    statusCodesExclude: ["5xx"],
  })
})
