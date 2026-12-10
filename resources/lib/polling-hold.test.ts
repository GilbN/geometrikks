import { describe, expect, it, vi } from "vite-plus/test"
import { createPollingHoldController } from "./polling-hold"

describe("createPollingHoldController", () => {
  it("pauses on the first hold and suppresses synthetic focus refetch on normal release", () => {
    const setFocused = vi.fn()
    const onAllowFocusRefetch = vi.fn()
    const controller = createPollingHoldController({ setFocused, onAllowFocusRefetch })

    const releaseA = controller.hold()
    const releaseB = controller.hold()
    expect(controller.isHeld()).toBe(true)
    expect(setFocused).toHaveBeenCalledTimes(1)
    expect(setFocused).toHaveBeenLastCalledWith(false)

    releaseA()
    expect(setFocused).toHaveBeenCalledTimes(1)

    // Releasing the same token twice must not clear another active hold.
    releaseA()
    expect(setFocused).toHaveBeenCalledTimes(1)

    releaseB()
    expect(controller.isHeld()).toBe(false)
    expect(onAllowFocusRefetch).toHaveBeenLastCalledWith(false)
    expect(setFocused).toHaveBeenCalledTimes(2)
    expect(setFocused).toHaveBeenLastCalledWith(undefined)
  })

  it("defers a real tab return until the hold releases and re-enables focus refetch", () => {
    const setFocused = vi.fn()
    const onAllowFocusRefetch = vi.fn()
    const notifyFocus = vi.fn()
    const controller = createPollingHoldController({ setFocused, onAllowFocusRefetch })

    const release = controller.hold()
    controller.onVisibilityChange(true, notifyFocus)
    controller.onVisibilityChange(false, notifyFocus)
    expect(notifyFocus).not.toHaveBeenCalled()

    release()
    expect(onAllowFocusRefetch).toHaveBeenLastCalledWith(true)
    expect(setFocused).toHaveBeenLastCalledWith(undefined)
  })

  it("re-enables focus refetch on real visibility returns when not held", () => {
    const onAllowFocusRefetch = vi.fn()
    const notifyFocus = vi.fn()
    const controller = createPollingHoldController({
      setFocused: vi.fn(),
      onAllowFocusRefetch,
    })

    const release = controller.hold()
    release()
    expect(onAllowFocusRefetch).toHaveBeenLastCalledWith(false)

    controller.onVisibilityChange(false, notifyFocus)
    expect(onAllowFocusRefetch).toHaveBeenLastCalledWith(true)
    expect(notifyFocus).toHaveBeenCalledTimes(1)
  })

  it("clears active holds on reset and ignores stale releases even after a new hold", () => {
    const setFocused = vi.fn()
    const onAllowFocusRefetch = vi.fn()
    const controller = createPollingHoldController({ setFocused, onAllowFocusRefetch })

    const staleRelease = controller.hold()
    controller.reset()
    expect(onAllowFocusRefetch).toHaveBeenLastCalledWith(true)
    expect(setFocused).toHaveBeenCalledTimes(2)
    expect(setFocused).toHaveBeenLastCalledWith(undefined)

    // A stale release from before reset must not release a hold taken after reset.
    const nextRelease = controller.hold()
    staleRelease()
    expect(controller.isHeld()).toBe(true)
    expect(setFocused).toHaveBeenCalledTimes(3)

    nextRelease()
    expect(controller.isHeld()).toBe(false)
  })
})
