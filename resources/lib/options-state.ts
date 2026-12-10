import { shouldRefetchOnFocus } from "./polling-hold"

/** Whether a filter picker's options are on screen, on their way, or failed. */
export type OptionsState = "ready" | "loading" | "retrying" | "failed"

/** TanStack resets a query without data to pending when it fetches again, clearing `isError`,
 *  so only `errorUpdatedAt` tells a retry from a first load. Offline, that fetch is paused
 *  rather than fetching. */
export function optionsState({
  hasData,
  isError,
  isFetching,
  isPaused = false,
  errorUpdatedAt,
}: {
  hasData: boolean
  isError: boolean
  isFetching: boolean
  isPaused?: boolean
  errorUpdatedAt: number
}): OptionsState {
  if (hasData) return "ready"
  if (isFetching || isPaused) return isError || errorUpdatedAt > 0 ? "retrying" : "loading"
  return isError ? "failed" : "loading"
}

/** Query options for a picker's options: once they failed, polls and focus refetches stop and the
 *  picker retries when the user opens it, so its status line does not re-announce the failure on
 *  every poll. */
export function holdWhenFailed(refetchInterval: number | false) {
  const failed = (query: { state: { status: string } }) => query.state.status === "error"
  return {
    refetchInterval: (query: { state: { status: string } }) =>
      failed(query) ? false : refetchInterval,
    refetchOnWindowFocus: (query: { state: { status: string } }) =>
      !failed(query) && shouldRefetchOnFocus(),
  }
}

/** Whether opening a picker refetches its options: they failed, their last refresh failed, or a
 *  picker already loaded them and they went stale since. Options no picker asked for yet load when
 *  the query is enabled. A fetch on its way is left alone, as `refetch()` would cancel and restart
 *  it. */
export function refetchOptionsOnOpen({
  wanted,
  state,
  isError = false,
  isStale,
  isFetching,
}: {
  wanted: boolean
  state: OptionsState
  isError?: boolean
  isStale: boolean
  isFetching: boolean
}): boolean {
  if (isFetching) return false
  if (state === "failed" || isError) return true
  return wanted && state === "ready" && isStale
}

/** Whether a tap on a row of the open Filters drawer retries its options: only failed ones, as the
 *  drawer's own open already refetched stale ones. A failed refresh counts though its cached
 *  options read `ready`, since a failed query no longer polls. */
export function retryFailedOptions({
  state,
  isError = false,
  isFetching,
}: {
  state: OptionsState
  isError?: boolean
  isFetching: boolean
}): boolean {
  if (isFetching) return false
  return state === "failed" || isError
}

/** A picker whose field reports failed options: its state and the line a failure reads. */
export interface PickerStatus {
  state: OptionsState
  errorText: string
  /** True while a remote search for the live text is still on its way. */
  searching?: boolean
}

export function isLoadingState(state: OptionsState): boolean {
  return state === "loading" || state === "retrying"
}

/** The text of a picker's one status line: nothing while options are listed and ready. */
export function pickerStatusText(
  status: PickerStatus,
  { empty, emptyText }: { empty: boolean; emptyText?: string },
): string {
  if (isLoadingState(status.state)) return "Loading…"
  if (status.state === "failed") return status.errorText
  if (empty && status.searching) return "Searching…"
  return empty ? (emptyText ?? "No matches") : ""
}

/** A phone row's system list. The tap or focus that opens it retries failed options through the
 *  row's `onOpen`, and the retry keeps it enabled, because loading would otherwise close the list that
 *  tap just opened. */
export function nativeListDisabled({
  disabled = false,
  loading = false,
  status,
  listed,
}: {
  disabled?: boolean
  loading?: boolean
  status?: PickerStatus
  listed: number
}): boolean {
  if (disabled) return true
  if (!status) return loading
  return status.state === "loading" && listed === 0
}
