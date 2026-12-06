import { describe, expect, it } from "vite-plus/test"

import {
  holdWhenFailed,
  nativeListDisabled,
  optionsState,
  pickerStatusText,
  refetchOptionsOnOpen,
  retryFailedOptions,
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

  it("retries while an offline try after a failure is paused, and loads while a first one is", () => {
    expect(
      optionsState({
        hasData: false,
        isError: false,
        isFetching: false,
        isPaused: true,
        errorUpdatedAt: 5,
      }),
    ).toBe("retrying")
    expect(optionsState({ ...settled, hasData: false, isPaused: true })).toBe("loading")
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

  it("reads Searching… only when a ready list is empty while a remote search is pending", () => {
    const searching: PickerStatus = { ...status("ready"), searching: true }
    expect(pickerStatusText(searching, { empty: true, emptyText: "No problems" })).toBe(
      "Searching…",
    )
    expect(pickerStatusText(searching, { empty: false, emptyText: "No problems" })).toBe("")
    expect(pickerStatusText({ ...status("failed"), searching: true }, { empty: true })).toBe(
      "Could not load the options.",
    )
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

describe("holdWhenFailed", () => {
  const query = (status: string) => ({ state: { status } })

  it("stops polls and focus refetches once the options failed, until the user retries", () => {
    const options = holdWhenFailed(30_000)
    expect(options.refetchInterval(query("error"))).toBe(false)
    expect(options.refetchOnWindowFocus(query("error"))).toBe(false)
  })

  it("keeps the page's polling and focus refetches otherwise", () => {
    const options = holdWhenFailed(30_000)
    expect(options.refetchInterval(query("success"))).toBe(30_000)
    expect(options.refetchInterval(query("pending"))).toBe(30_000)
    expect(options.refetchOnWindowFocus(query("success"))).toBe(true)
    expect(holdWhenFailed(false).refetchInterval(query("success"))).toBe(false)
  })
})

describe("refetchOptionsOnOpen", () => {
  it("refetches a failed refresh whose cached options are not stale yet", () => {
    expect(
      refetchOptionsOnOpen({
        wanted: true,
        state: "ready",
        isError: true,
        isStale: false,
        isFetching: false,
      }),
    ).toBe(true)
  })

  it("leaves options the picker never asked for to the first load", () => {
    expect(
      refetchOptionsOnOpen({ wanted: false, state: "loading", isStale: true, isFetching: false }),
    ).toBe(false)
  })

  it("refetches stale or failed options when a picker opens", () => {
    expect(
      refetchOptionsOnOpen({ wanted: true, state: "ready", isStale: true, isFetching: false }),
    ).toBe(true)
    expect(
      refetchOptionsOnOpen({ wanted: true, state: "failed", isStale: false, isFetching: false }),
    ).toBe(true)
    expect(
      refetchOptionsOnOpen({ wanted: false, state: "failed", isStale: true, isFetching: false }),
    ).toBe(true)
  })

  it("keeps fresh options and a fetch already on its way", () => {
    expect(
      refetchOptionsOnOpen({ wanted: true, state: "ready", isStale: false, isFetching: false }),
    ).toBe(false)
    expect(
      refetchOptionsOnOpen({ wanted: true, state: "loading", isStale: true, isFetching: false }),
    ).toBe(false)
    expect(
      refetchOptionsOnOpen({ wanted: true, state: "retrying", isStale: true, isFetching: false }),
    ).toBe(false)
  })

  it("leaves a background refetch of listed options running", () => {
    expect(
      refetchOptionsOnOpen({ wanted: true, state: "ready", isStale: true, isFetching: true }),
    ).toBe(false)
  })
})

describe("retryFailedOptions", () => {
  it("retries failed options that are not on their way", () => {
    expect(retryFailedOptions({ state: "failed", isFetching: false })).toBe(true)
  })

  it("retries a failed refresh while its cached options stay listed", () => {
    expect(retryFailedOptions({ state: "ready", isError: true, isFetching: false })).toBe(true)
    expect(retryFailedOptions({ state: "ready", isError: true, isFetching: true })).toBe(false)
  })

  it("leaves ready, stale or loading options and a fetch on its way alone", () => {
    expect(retryFailedOptions({ state: "ready", isError: false, isFetching: false })).toBe(false)
    expect(retryFailedOptions({ state: "ready", isFetching: false })).toBe(false)
    expect(retryFailedOptions({ state: "loading", isFetching: false })).toBe(false)
    expect(retryFailedOptions({ state: "retrying", isFetching: true })).toBe(false)
    expect(retryFailedOptions({ state: "failed", isFetching: true })).toBe(false)
  })
})
