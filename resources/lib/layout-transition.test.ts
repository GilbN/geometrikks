import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test"
import {
  beginLayoutTransition,
  enqueueResizeFlush,
  isLayoutTransitioning,
  subscribeLayoutTransition,
} from "./layout-transition"

const activeCleanups: Array<() => void> = []

function track(end: () => void): () => void {
  activeCleanups.push(end)
  return end
}

function fakeElement(
  animations: Array<Partial<Animation> & { transitionProperty?: string }> = [],
): HTMLElement {
  const target = new EventTarget() as unknown as HTMLElement & {
    getAnimations?: () => Animation[]
  }
  if (animations.length > 0) {
    target.getAnimations = () => animations as Animation[]
  }
  return target
}

function transitionEvent(type: "transitionend" | "transitioncancel", propertyName: string): Event {
  const event = new Event(type)
  Object.defineProperty(event, "propertyName", { value: propertyName })
  return event
}

describe("layout-transition", () => {
  beforeEach(() => {
    vi.stubGlobal("window", {
      matchMedia: () => ({ matches: false }),
    })
  })

  afterEach(() => {
    while (activeCleanups.length > 0) activeCleanups.pop()?.()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("tracks active state until transitionend for the matching property", () => {
    const element = fakeElement()
    const events: boolean[] = []
    const unsubscribe = subscribeLayoutTransition((active) => events.push(active))

    track(beginLayoutTransition(element, "width", 500))
    expect(isLayoutTransitioning()).toBe(true)
    expect(events).toEqual([true])

    element.dispatchEvent(transitionEvent("transitionend", "opacity"))
    expect(isLayoutTransitioning()).toBe(true)

    element.dispatchEvent(transitionEvent("transitionend", "width"))
    expect(isLayoutTransitioning()).toBe(false)
    expect(events).toEqual([true, false])

    unsubscribe()
  })

  it("ignores transitioncancel when a replacement transition is already running", () => {
    const running = [{ playState: "running" as const, transitionProperty: "width" }]
    const element = fakeElement(running)
    track(beginLayoutTransition(element, "width", 500))

    element.dispatchEvent(transitionEvent("transitioncancel", "width"))
    expect(isLayoutTransitioning()).toBe(true)

    running.length = 0
    element.dispatchEvent(transitionEvent("transitionend", "width"))
    expect(isLayoutTransitioning()).toBe(false)
  })

  it("falls back to the safety timer if transitionend never fires", () => {
    vi.useFakeTimers()
    const element = fakeElement()
    track(beginLayoutTransition(element, "width", 250))
    expect(isLayoutTransitioning()).toBe(true)

    vi.advanceTimersByTime(250)
    expect(isLayoutTransitioning()).toBe(false)
  })

  it("skips transitions when prefers-reduced-motion is reduce", () => {
    vi.stubGlobal("window", {
      matchMedia: (query: string) => ({ matches: query === "(prefers-reduced-motion: reduce)" }),
    })
    const element = fakeElement()
    track(beginLayoutTransition(element, "width", 250))
    expect(isLayoutTransitioning()).toBe(false)
  })

  it("runs queued resize flushes one per animation frame and survives a throwing callback", () => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.push(cb)
      return frames.length
    })
    vi.stubGlobal("cancelAnimationFrame", () => {})

    const element = fakeElement()
    const end = track(beginLayoutTransition(element, "width", 500))

    const order: string[] = []
    enqueueResizeFlush(() => {
      order.push("first")
      throw new Error("boom")
    })
    const cancelSecond = enqueueResizeFlush(() => order.push("second"))
    enqueueResizeFlush(() => order.push("third"))
    cancelSecond()

    expect(order).toEqual([])

    end()
    const frame1 = frames.pop()
    expect(frame1).toBeDefined()
    expect(() => frame1?.(16)).toThrow("boom")
    expect(order).toEqual(["first"])

    const frame2 = frames.pop()
    expect(frame2).toBeDefined()
    frame2?.(32)
    expect(order).toEqual(["first", "third"])
  })
})
