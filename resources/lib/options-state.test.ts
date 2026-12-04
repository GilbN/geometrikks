import { describe, expect, it } from "vite-plus/test"

import { optionsState } from "./options-state"

describe("optionsState", () => {
  it("is ready once options arrived, even after a later refresh failed", () => {
    expect(optionsState({ hasData: true, isError: false, isFetching: false })).toBe("ready")
    expect(optionsState({ hasData: true, isError: true, isFetching: false })).toBe("ready")
  })

  it("loads before the first answer", () => {
    expect(optionsState({ hasData: false, isError: false, isFetching: true })).toBe("loading")
    expect(optionsState({ hasData: false, isError: false, isFetching: false })).toBe("loading")
  })

  it("loads again while a retry runs, though the last try failed", () => {
    expect(optionsState({ hasData: false, isError: true, isFetching: true })).toBe("loading")
  })

  it("fails only once a try has failed and none is running", () => {
    expect(optionsState({ hasData: false, isError: true, isFetching: false })).toBe("failed")
  })
})
