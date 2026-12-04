/** Whether a filter picker's options are on screen, on their way, or failed. */
export type OptionsState = "ready" | "loading" | "retrying" | "failed"

/** TanStack resets a query without data to pending when it fetches again, clearing `isError`,
 *  so only `errorUpdatedAt` tells a retry from a first load. */
export function optionsState({
  hasData,
  isError,
  isFetching,
  errorUpdatedAt,
}: {
  hasData: boolean
  isError: boolean
  isFetching: boolean
  errorUpdatedAt: number
}): OptionsState {
  if (hasData) return "ready"
  if (isFetching) return isError || errorUpdatedAt > 0 ? "retrying" : "loading"
  return isError ? "failed" : "loading"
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

/** A phone row's system list. A retry after a failure keeps it enabled, because loading would
 *  otherwise close a list the tap that started the retry just opened. */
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
