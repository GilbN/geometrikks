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
    refetchOnWindowFocus: (query: { state: { status: string } }) => !failed(query),
  }
}

/** Whether opening a picker refetches its options: they failed, or a picker already loaded them and
 *  they went stale since. Options no picker asked for yet load when the query is enabled. A fetch
 *  on its way is left alone, as `refetch()` would cancel and restart it. */
export function refetchOptionsOnOpen({
  wanted,
  state,
  isStale,
  isFetching,
}: {
  wanted: boolean
  state: OptionsState
  isStale: boolean
  isFetching: boolean
}): boolean {
  if (isFetching) return false
  if (state === "failed") return true
  return wanted && state === "ready" && isStale
}

/** Whether a tap on a row of the open Filters drawer retries its options: only failed ones, as the
 *  drawer's own open already refetched stale ones. */
export function retryFailedOptions({
  state,
  isFetching,
}: {
  state: OptionsState
  isFetching: boolean
}): boolean {
  return state === "failed" && !isFetching
}

/** A picker whose field reports failed options: its state and the line a failure reads. */
export interface PickerStatus {
  state: OptionsState
  errorText: string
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
  return empty ? (emptyText ?? "No matches") : ""
}

/** A phone row's system list. The tap that opens it retries failed options through the row's
 *  `onOpen`, and the retry keeps it enabled, because loading would otherwise close the list that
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
