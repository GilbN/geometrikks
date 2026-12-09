/**
 * Coordinates temporary auto-refresh pauses ("polling holds") for menus,
 * dialogs and chart drags outside React state.
 *
 * Pausing TanStack Query via `focusManager.setFocused(false)` stops interval
 * polling without re-rendering context consumers. Releasing restores focus
 * without firing a synthetic window-focus refetch unless the browser tab
 * actually became visible while the hold was active.
 */
import { focusManager } from "@tanstack/react-query"

let allowFocusRefetch = true

/**
 * Whether TanStack Query's `refetchOnWindowFocus` should run on the current
 * focus notification. Stays `true` for real tab returns and tests, and turns
 * `false` when releasing a polling hold that never saw a tab return.
 */
export function shouldRefetchOnFocus(): boolean {
  return allowFocusRefetch
}

export interface PollingHoldOptions {
  setFocused?: (focused: boolean | undefined) => void
  onAllowFocusRefetch?: (allow: boolean) => void
}

export function createPollingHoldController(options: PollingHoldOptions = {}) {
  const setFocused =
    options.setFocused ?? ((focused: boolean | undefined) => focusManager.setFocused(focused))
  const setAllowFocusRefetch =
    options.onAllowFocusRefetch ??
    ((allow: boolean) => {
      allowFocusRefetch = allow
    })

  let count = 0
  let generation = 0
  let deferredFocusReturn = false

  return {
    isHeld(): boolean {
      return count > 0
    },
    hold(): () => void {
      const tokenGeneration = generation
      count += 1
      if (count === 1) {
        deferredFocusReturn = false
        setFocused(false)
      }
      let released = false
      return () => {
        if (released || tokenGeneration !== generation) return
        released = true
        if (count === 0) return
        count -= 1
        if (count === 0) {
          const shouldRefetch = deferredFocusReturn
          deferredFocusReturn = false
          setAllowFocusRefetch(shouldRefetch)
          setFocused(undefined)
        }
      }
    },
    onVisibilityChange(hidden: boolean, notifyFocus: () => void) {
      if (hidden) {
        if (count === 0) notifyFocus()
        return
      }
      if (count > 0) {
        deferredFocusReturn = true
        return
      }
      setAllowFocusRefetch(true)
      notifyFocus()
    },
    reset() {
      generation += 1
      deferredFocusReturn = false
      setAllowFocusRefetch(true)
      if (count > 0) {
        count = 0
        setFocused(undefined)
      }
    },
  }
}

const defaultController = createPollingHoldController()

/** Acquire a polling hold and return its idempotent release function. */
export function holdPolling(): () => void {
  return defaultController.hold()
}

/**
 * Wire TanStack Query's global `focusManager` visibility listener through the
 * polling-hold controller so real tab returns still refetch while hold
 * releases do not. Call once at app startup next to `new QueryClient()`.
 */
export function installPollingHoldFocusListener(): void {
  focusManager.setEventListener((handleFocus) => {
    if (typeof window === "undefined") return
    const listener = () =>
      defaultController.onVisibilityChange(document.visibilityState === "hidden", () =>
        handleFocus(),
      )
    window.addEventListener("visibilitychange", listener, false)
    return () => {
      window.removeEventListener("visibilitychange", listener)
    }
  })
}
