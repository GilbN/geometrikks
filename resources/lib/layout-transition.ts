/**
 * Coordinates heavy resize subscribers (charts, maps, fit-to-width tables) with
 * animated shell layout transitions such as collapsing or expanding the desktop
 * sidebar. While a transition is running, consumers defer expensive redraws and
 * flush one per animation frame once the layout settles.
 */

type TransitionListener = (active: boolean) => void

const activeTokens = new Set<symbol>()
const listeners = new Set<TransitionListener>()

type FlushEntry = { run: () => void; cancelled: boolean }
const flushQueue: FlushEntry[] = []
let flushFrame = 0

function notify(active: boolean) {
  for (const listener of listeners) {
    try {
      listener(active)
    } catch {
      // One subscriber throwing must not skip remaining subscribers.
    }
  }
}

function scheduleDrain() {
  if (flushFrame !== 0 || flushQueue.length === 0 || activeTokens.size > 0) return
  if (typeof requestAnimationFrame !== "function") {
    while (flushQueue.length > 0 && activeTokens.size === 0) {
      const next = flushQueue.shift()
      if (next && !next.cancelled) {
        try {
          next.run()
        } catch {
          // Continue draining remaining flushes.
        }
      }
    }
    return
  }
  flushFrame = requestAnimationFrame(() => {
    flushFrame = 0
    if (activeTokens.size > 0) return
    try {
      while (flushQueue.length > 0) {
        const next = flushQueue.shift()
        if (next && !next.cancelled) {
          next.run()
          break
        }
      }
    } finally {
      if (flushQueue.length > 0) scheduleDrain()
    }
  })
}

function hasRunningTransition(element: HTMLElement, propertyName: string): boolean {
  if (typeof element.getAnimations !== "function") return false
  return element.getAnimations().some((animation) => {
    if (animation.playState !== "running") return false
    const cssTransition = animation as Animation & { transitionProperty?: string }
    return !cssTransition.transitionProperty || cssTransition.transitionProperty === propertyName
  })
}

export function isLayoutTransitioning(): boolean {
  return activeTokens.size > 0
}

export function subscribeLayoutTransition(listener: TransitionListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * Queue a post-transition resize redraw. Queued callbacks run one per animation
 * frame once no layout transition is active, so several charts or a map and a
 * chart do not stack into one long main-thread task.
 */
export function enqueueResizeFlush(run: () => void): () => void {
  const entry: FlushEntry = { run, cancelled: false }
  flushQueue.push(entry)
  scheduleDrain()
  return () => {
    entry.cancelled = true
  }
}

/**
 * Measure an element's content box in whole pixels (matching ResizeObserver's
 * `contentRect`, without forcing style recalc when an entry is already given).
 */
export function measureContentBox(node: HTMLElement): { width: number; height: number } {
  const style = window.getComputedStyle(node)
  const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0)
  const padY = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0)
  return {
    width: Math.max(0, Math.round(node.clientWidth - padX)),
    height: Math.max(0, Math.round(node.clientHeight - padY)),
  }
}

export type SettledResizeSize = { width: number; height: number }

export interface SettledResizeOptions {
  /** Called on normal resizes (throttled/coalesced) and once via the flush queue after a layout transition settles. */
  onResize: (size: SettledResizeSize) => void
  /** Called on each ResizeObserver frame while a layout transition is running (for cheap compositor transforms). */
  onTransitionResize?: (size: SettledResizeSize) => void
  /** Optional throttle in ms for non-transition resizes (0 coalesces per animation frame). */
  throttleMs?: number
}

/**
 * Observe an element's content box while respecting active shell layout
 * transitions. During a transition, `onResize` is deferred and queued through
 * `enqueueResizeFlush` once the transition ends; optional `onTransitionResize`
 * still receives live dimensions for compositor-only scaling.
 */
export function observeSettledResize(node: HTMLElement, options: SettledResizeOptions): () => void {
  if (typeof ResizeObserver === "undefined") return () => {}

  const { onResize, onTransitionResize, throttleMs = 0 } = options
  let pendingTransition = false
  let cancelFlush: (() => void) | null = null
  let frame = 0
  let throttleTimer: ReturnType<typeof setTimeout> | null = null
  let trailingPending = false
  let lastRunAt = 0

  const cancelScheduled = () => {
    cancelFlush?.()
    cancelFlush = null
    if (frame !== 0) {
      cancelAnimationFrame(frame)
      frame = 0
    }
    if (throttleTimer !== null) {
      clearTimeout(throttleTimer)
      throttleTimer = null
    }
    trailingPending = false
  }

  const runLive = () => {
    if (isLayoutTransitioning()) {
      pendingTransition = true
      return
    }
    lastRunAt = performance.now()
    onResize(measureContentBox(node))
  }

  const scheduleLive = () => {
    if (throttleMs > 0) {
      const elapsed = performance.now() - lastRunAt
      if (elapsed >= throttleMs && throttleTimer === null) {
        runLive()
        throttleTimer = setTimeout(() => {
          throttleTimer = null
          if (trailingPending) {
            trailingPending = false
            runLive()
          }
        }, throttleMs)
      } else {
        trailingPending = true
        if (throttleTimer === null) {
          throttleTimer = setTimeout(
            () => {
              throttleTimer = null
              if (trailingPending) {
                trailingPending = false
                runLive()
              }
            },
            Math.max(0, throttleMs - elapsed),
          )
        }
      }
      return
    }

    if (typeof requestAnimationFrame !== "function") {
      runLive()
      return
    }
    if (frame !== 0) cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      frame = 0
      runLive()
    })
  }

  const observer = new ResizeObserver(([entry]) => {
    if (!entry) return
    const size = {
      width: Math.max(0, Math.round(entry.contentRect.width)),
      height: Math.max(0, Math.round(entry.contentRect.height)),
    }
    if (isLayoutTransitioning()) {
      pendingTransition = true
      onTransitionResize?.(size)
      return
    }
    scheduleLive()
  })
  observer.observe(node)

  const unsubscribe = subscribeLayoutTransition((active) => {
    if (active) {
      if (cancelFlush) {
        cancelFlush()
        cancelFlush = null
        pendingTransition = true
      }
      return
    }
    if (!pendingTransition) return
    pendingTransition = false
    cancelFlush?.()
    cancelFlush = enqueueResizeFlush(() => {
      cancelFlush = null
      onResize(measureContentBox(node))
    })
  })

  return () => {
    observer.disconnect()
    unsubscribe()
    cancelScheduled()
  }
}

/**
 * Mark a CSS transition on `element` as active until `transitionend` /
 * `transitioncancel` for `propertyName`, until `getAnimations()` shows no
 * running transition on the second frame (reduced motion or hidden element), or
 * until `fallbackMs` elapses. Returns an idempotent end/cleanup function.
 */
export function beginLayoutTransition(
  element: HTMLElement | null,
  propertyName: string,
  fallbackMs = 400,
): () => void {
  if (!element || typeof window === "undefined") return () => {}
  if (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    return () => {}
  }

  const token = Symbol(propertyName)
  const wasActive = activeTokens.size > 0
  activeTokens.add(token)
  if (!wasActive) notify(true)

  let ended = false
  let checkFrame = 0
  let checkFrame2 = 0
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null

  const end = () => {
    if (ended) return
    ended = true
    element.removeEventListener("transitionend", onTransitionDone)
    element.removeEventListener("transitioncancel", onTransitionDone)
    if (checkFrame !== 0) cancelAnimationFrame(checkFrame)
    if (checkFrame2 !== 0) cancelAnimationFrame(checkFrame2)
    if (fallbackTimer !== null) clearTimeout(fallbackTimer)
    activeTokens.delete(token)
    if (activeTokens.size === 0) {
      notify(false)
      scheduleDrain()
    }
  }

  const onTransitionDone = (event: TransitionEvent) => {
    if (event.target !== element || event.propertyName !== propertyName) return
    // Reversing a transition mid-slide fires transitioncancel for the old run
    // while the replacement transition is already active on the element.
    if (hasRunningTransition(element, propertyName)) return
    end()
  }

  element.addEventListener("transitionend", onTransitionDone)
  element.addEventListener("transitioncancel", onTransitionDone)

  // Check on the second animation frame so the first frame's style recalc has
  // started the CSS transition before we inspect getAnimations().
  if (typeof requestAnimationFrame === "function") {
    checkFrame = requestAnimationFrame(() => {
      checkFrame = 0
      if (ended) return
      checkFrame2 = requestAnimationFrame(() => {
        checkFrame2 = 0
        if (ended || typeof element.getAnimations !== "function") return
        if (!hasRunningTransition(element, propertyName)) end()
      })
    })
  }

  fallbackTimer = setTimeout(end, fallbackMs)

  return end
}
