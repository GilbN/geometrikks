import { describe, expect, it } from "vite-plus/test"

import {
  nativeListDisabled,
  optionsState,
  pickerStatusText,
  type PickerStatus,
} from "./options-state"

describe("optionsState", () => {
  const settled = { isError: false, isFetching: false, errorUpdatedAt: 0 }

  it("is ready once options arrived, even after a later refresh failed", () => {
    expect(optionsState({ ...settled, hasData: true })).toBe("ready")
    expect(optionsState({ ...settled, hasData: true, isError: true, errorUpdatedAt: 5 })).toBe(
      "ready",
    )
  })

  it("loads before the first answer", () => {
    expect(optionsState({ ...settled, hasData: false, isFetching: true })).toBe("loading")
    expect(optionsState({ ...settled, hasData: false })).toBe("loading")
  })

  it("retries while a try runs after a failed one, though TanStack cleared isError for it", () => {
    expect(
      optionsState({ hasData: false, isError: false, isFetching: true, errorUpdatedAt: 5 }),
    ).toBe("retrying")
    expect(
      optionsState({ hasData: false, isError: true, isFetching: true, errorUpdatedAt: 5 }),
    ).toBe("retrying")
  })

  it("fails only once a try has failed and none is running", () => {
    expect(
      optionsState({ hasData: false, isError: true, isFetching: false, errorUpdatedAt: 5 }),
    ).toBe("failed")
  })
})

describe("pickerStatusText", () => {
  const status = (state: PickerStatus["state"]): PickerStatus => ({
    state,
    errorText: "Could not load the options.",
  })

  it("reads Loading… on a first load and on a retry, with options listed or not", () => {
    for (const state of ["loading", "retrying"] as const) {
      expect(pickerStatusText(status(state), { empty: true, emptyText: "No levels" })).toBe(
        "Loading…",
      )
      expect(pickerStatusText(status(state), { empty: false, emptyText: "No levels" })).toBe(
        "Loading…",
      )
    }
  })

  it("reads the failure whether or not selected options are listed", () => {
    expect(pickerStatusText(status("failed"), { empty: true })).toBe("Could not load the options.")
    expect(pickerStatusText(status("failed"), { empty: false })).toBe("Could not load the options.")
  })

  it("reads the empty text on an empty ready list, and nothing on a listed one", () => {
    expect(pickerStatusText(status("ready"), { empty: true, emptyText: "No levels" })).toBe(
      "No levels",
    )
    expect(pickerStatusText(status("ready"), { empty: true })).toBe("No matches")
    expect(pickerStatusText(status("ready"), { empty: false, emptyText: "No levels" })).toBe("")
  })
})

describe("nativeListDisabled", () => {
  const status = (state: PickerStatus["state"]): PickerStatus => ({
    state,
    errorText: "Could not load the options.",
  })

  it("keeps a reporting field's list open through a retry after a failure", () => {
    expect(nativeListDisabled({ status: status("retrying"), listed: 0 })).toBe(false)
    expect(nativeListDisabled({ status: status("failed"), listed: 0 })).toBe(false)
  })

  it("disables a reporting field only on a first load with nothing to list", () => {
    expect(nativeListDisabled({ status: status("loading"), listed: 0 })).toBe(true)
    expect(nativeListDisabled({ status: status("loading"), listed: 1 })).toBe(false)
  })

  it("disables any other field while it loads, as before", () => {
    expect(nativeListDisabled({ loading: true, listed: 3 })).toBe(true)
    expect(nativeListDisabled({ loading: false, listed: 0 })).toBe(false)
  })

  it("stays disabled when the row is", () => {
    expect(nativeListDisabled({ disabled: true, status: status("ready"), listed: 2 })).toBe(true)
  })
})
