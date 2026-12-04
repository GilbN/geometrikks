/** Whether a filter picker's options are on screen, on their way, or failed. TanStack keeps
 *  `isError` while a retry runs, so a retry in flight reads as loading. */
export type OptionsState = "ready" | "loading" | "failed"

export function optionsState({
  hasData,
  isError,
  isFetching,
}: {
  hasData: boolean
  isError: boolean
  isFetching: boolean
}): OptionsState {
  if (hasData) return "ready"
  return isError && !isFetching ? "failed" : "loading"
}
