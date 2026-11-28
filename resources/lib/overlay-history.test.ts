import { afterEach, describe, expect, it, vi } from "vite-plus/test"
import { createBrowserHistory, createMemoryHistory } from "@tanstack/react-router"
import {
  createOverlayHistory,
  overlayCloseAction,
  overlaysAbove,
  planOverlaySteps,
} from "./overlay-history"

describe("overlayCloseAction", () => {
  it("goes back when the overlay owns the current entry", () => {
    expect(overlayCloseAction("panel", "panel")).toBe("back")
  })

  it("leaves history alone when another overlay owns the entry", () => {
    expect(overlayCloseAction("inspector", "panel")).toBe("none")
  })

  it("leaves history alone on a plain entry", () => {
    expect(overlayCloseAction(undefined, "panel")).toBe("none")
  })
})

describe("planOverlaySteps", () => {
  it("goes back when the top overlay closes", () => {
    expect(planOverlaySteps("more", ["more"], [])).toEqual([{ type: "back" }])
  })

  it("reuses the entry when the top overlay hands over to another", () => {
    expect(planOverlaySteps("feed", ["feed"], ["detail"])).toEqual([
      { type: "replace", overlay: "detail" },
    ])
  })

  it("pushes an entry per opened overlay", () => {
    expect(planOverlaySteps(undefined, [], ["layers", "detail"])).toEqual([
      { type: "push", overlay: "layers" },
      { type: "push", overlay: "detail" },
    ])
  })

  it("does nothing when a lower overlay closes", () => {
    expect(planOverlaySteps("inspector", ["layers"], [])).toEqual([])
  })
})

describe("overlaysAbove", () => {
  it("lists the overlays opened after the entry's", () => {
    expect(overlaysAbove(["layers", "detail", "inspector"], "layers")).toEqual([
      "detail",
      "inspector",
    ])
  })

  it("lists every overlay for a plain or unknown entry", () => {
    expect(overlaysAbove(["layers", "detail"], undefined)).toEqual(["layers", "detail"])
    expect(overlaysAbove(["layers"], "more")).toEqual(["layers"])
  })
})

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

function setup(initialEntries = ["/map"]) {
  const history = createMemoryHistory({ initialEntries })
  const overlays = createOverlayHistory(history)
  overlays.setActive(true)
  const stop = overlays.start()
  const entry = (id: string, adopt = false) => {
    const close = vi.fn(() => overlays.closed(id))
    overlays.register(id, adopt, close)
    return close
  }
  return { history, overlays, stop, entry }
}

describe("createOverlayHistory", () => {
  it("pushes the same href for an opened overlay and goes back when it closes", async () => {
    const { history, overlays, entry } = setup(["/", "/map?layer=x"])
    entry("more")
    overlays.opened("more")
    await settle()
    expect(history.location.href).toBe("/map?layer=x")
    expect(history.location.state.overlay).toBe("more")
    expect(history.location.state.__TSR_index).toBe(2)

    overlays.closed("more")
    await settle()
    expect(history.location.state.__TSR_index).toBe(1)
    expect(history.location.state.overlay).toBeUndefined()
  })

  it("leaves the inspector's link back off an overlay pushed above it", async () => {
    const { history, overlays, entry } = setup(["/access-logs?record=3"])
    history.push("/access-logs?inspect=1.2.3.4", {
      overlay: "inspector",
      fromRecord: { label: "Request #3", key: "below" },
    })
    entry("range")
    overlays.opened("range")
    await settle()
    expect(history.location.state.overlay).toBe("range")
    expect(history.location.state.fromRecord).toBeUndefined()
  })

  it("closes the top overlay on Back, one per entry", async () => {
    const { history, overlays, entry } = setup()
    const closeLayers = entry("layers")
    const closeDetail = entry("detail")
    overlays.opened("layers")
    await settle()
    overlays.opened("detail")
    await settle()

    history.back()
    await settle()
    expect(closeDetail).toHaveBeenCalledOnce()
    expect(closeLayers).not.toHaveBeenCalled()
    expect(history.location.state.overlay).toBe("layers")

    history.back()
    await settle()
    expect(closeLayers).toHaveBeenCalledOnce()
    expect(history.location.state.__TSR_index).toBe(0)
  })

  it("replaces the entry when one overlay hands over to another", async () => {
    const { history, overlays, entry } = setup()
    entry("feed")
    entry("detail")
    overlays.opened("feed")
    await settle()
    overlays.closed("feed")
    overlays.opened("detail")
    await settle()
    expect(history.location.state.__TSR_index).toBe(1)
    expect(history.location.state.overlay).toBe("detail")
  })

  it("pushes nothing for an adopted overlay and never closes it on a pop", async () => {
    const { history, overlays, entry } = setup()
    const closeDetail = entry("detail")
    const closeInspector = entry("inspector", true)
    overlays.opened("detail")
    await settle()
    history.push("/map?inspect=1.2.3.4", { overlay: "inspector" })
    overlays.opened("inspector")
    await settle()
    expect(history.location.state.__TSR_index).toBe(2)

    history.back()
    await settle()
    expect(closeInspector).not.toHaveBeenCalled()
    expect(closeDetail).not.toHaveBeenCalled()
  })

  it("lets an adopted overlay go back only from its own entry", async () => {
    const { history, overlays, entry } = setup(["/", "/map"])
    entry("inspector", true)
    expect(overlays.backFrom("inspector")).toBe(false)

    history.push("/map?inspect=1.2.3.4", { overlay: "inspector" })
    expect(overlays.backFrom("inspector")).toBe(true)
    await settle()
    expect(history.location.state.__TSR_index).toBe(1)
  })

  it("skips an adopted overlay's entry once a filter in a drawer above it drops it from the URL", async () => {
    const { history, overlays, entry } = setup(["/", "/debug-logs"])
    overlays.register("record", true, vi.fn(), (href) => href.includes("record="))
    history.push("/debug-logs?record=1", { overlay: "record" })
    overlays.opened("record")
    entry("actions")
    overlays.opened("actions")
    await settle()
    expect(history.location.state.__TSR_index).toBe(3)

    history.replace("/debug-logs", {})
    overlays.closed("actions")
    await settle()
    expect(history.location.state.__TSR_index).toBe(1)
    expect(history.location.href).toBe("/debug-logs")
    expect(history.location.state.overlay).toBeUndefined()
  })

  it("carries the filtered URL past an adopted overlay's dropped entry", async () => {
    const { history, overlays, entry } = setup(["/", "/access-logs"])
    overlays.register("record", true, vi.fn(), (href) => href.includes("record="))
    history.push("/access-logs?record=1", { overlay: "record" })
    overlays.opened("record")
    entry("actions")
    overlays.opened("actions")
    await settle()

    history.replace("/access-logs?ip=1", {})
    overlays.closed("actions")
    await settle()
    expect(history.location.state.__TSR_index).toBe(1)
    expect(history.location.href).toBe("/access-logs?ip=1")
  })

  it("keeps an adopted overlay's entry while the URL still opens it", async () => {
    const { history, overlays } = setup(["/", "/access-logs"])
    overlays.register("record", true, vi.fn(), (href) => href.includes("record="))
    history.push("/access-logs?record=1", { overlay: "record" })
    overlays.opened("record")
    history.push("/map", {})
    await settle()

    history.back()
    await settle()
    expect(history.location.state.__TSR_index).toBe(2)
    expect(history.location.href).toBe("/access-logs?record=1")
    expect(history.location.state.overlay).toBe("record")
  })

  it("skips the entry of a lower overlay that closed under an open one", async () => {
    const { history, overlays, entry } = setup(["/", "/map"])
    entry("layers")
    entry("detail")
    overlays.opened("layers")
    await settle()
    overlays.opened("detail")
    await settle()
    overlays.closed("layers")
    await settle()
    expect(history.location.state.overlay).toBe("detail")

    history.back()
    await settle()
    expect(history.location.state.__TSR_index).toBe(1)
    expect(history.location.href).toBe("/map")
  })

  it("replaces a closed overlay's entry with a plain one on Forward", async () => {
    const { history, overlays, entry } = setup()
    entry("more")
    overlays.opened("more")
    await settle()
    history.back()
    await settle()

    history.forward()
    await settle()
    expect(history.location.state.__TSR_index).toBe(1)
    expect(history.location.state.overlay).toBeUndefined()
  })

  it("replaces a stale overlay entry on start", () => {
    const history = createMemoryHistory({ initialEntries: ["/map"] })
    history.replace("/map", { overlay: "more" })
    const overlays = createOverlayHistory(history)
    overlays.start()
    expect(history.location.state.overlay).toBeUndefined()
    expect(history.location.href).toBe("/map")
  })

  it("keeps the overlay's entry and its URL when the page replaces it", async () => {
    const { history, overlays, entry } = setup()
    const closeLayers = entry("layers")
    overlays.opened("layers")
    await settle()
    history.replace("/map?country=NO", {})
    await settle()
    expect(history.location.state.overlay).toBe("layers")

    history.back()
    await settle()
    expect(closeLayers).toHaveBeenCalledOnce()
    expect(history.location.state.__TSR_index).toBe(0)
    expect(history.location.href).toBe("/map?country=NO")
  })

  it("goes back with the new URL when a drawer filters and closes in one go", async () => {
    const { history, overlays, entry } = setup(["/access-logs"])
    entry("actions")
    overlays.opened("actions")
    await settle()

    history.replace("/access-logs?ip=1", {})
    overlays.closed("actions")
    await settle()
    expect(history.location.state.__TSR_index).toBe(0)
    expect(history.location.href).toBe("/access-logs?ip=1")
  })

  it("keeps a filter set in one overlay through its handover to the next and Back", async () => {
    const { history, overlays, entry } = setup()
    entry("layers")
    entry("detail")
    overlays.opened("layers")
    await settle()
    history.replace("/map?country=NO", {})
    await settle()
    overlays.closed("layers")
    overlays.opened("detail")
    await settle()

    history.back()
    await settle()
    expect(history.location.state.__TSR_index).toBe(0)
    expect(history.location.href).toBe("/map?country=NO")
  })

  it("keeps a filter set under the upper of two overlays through both Backs", async () => {
    const { history, overlays, entry } = setup()
    entry("lower")
    entry("upper")
    overlays.opened("lower")
    await settle()
    overlays.opened("upper")
    await settle()
    history.replace("/map?country=NO", {})
    await settle()

    history.back()
    await settle()
    expect(history.location.state.overlay).toBe("lower")
    expect(history.location.href).toBe("/map?country=NO")

    history.back()
    await settle()
    expect(history.location.state.__TSR_index).toBe(0)
    expect(history.location.href).toBe("/map?country=NO")
  })

  it("carries a URL only from an entry the page replaced while its overlay was open", async () => {
    const { history, overlays, entry } = setup()
    entry("layers")
    history.push("/map?country=NO", {})
    overlays.opened("layers")
    await settle()

    history.go(-2)
    await settle()
    expect(history.location.state.__TSR_index).toBe(0)
    expect(history.location.href).toBe("/map")
  })

  it("ignores a pop the blocker cancelled and drops the URL it would have carried", async () => {
    const { history, overlays, entry } = setup()
    const closeLayers = entry("layers")
    const closeDetail = entry("detail")
    overlays.opened("layers")
    await settle()
    overlays.opened("detail")
    await settle()
    history.replace("/map?country=NO", {})
    await settle()
    overlays.closed("layers")
    await settle()

    history.back()
    // The manager's own Back past the closed layers entry is the one blocked.
    const back = history.back
    history.back = () => {
      history.back = back
      history.notify({ type: "BACK" })
    }
    await settle()
    expect(closeDetail).toHaveBeenCalledOnce()
    expect(history.location.state.__TSR_index).toBe(1)

    history.notify({ type: "BACK" })
    await settle()
    expect(closeLayers).not.toHaveBeenCalled()
    expect(history.location.state.__TSR_index).toBe(1)

    history.back()
    await settle()
    expect(history.location.state.__TSR_index).toBe(0)
    expect(history.location.href).toBe("/map")
  })

  it("releases an overlay closed by a navigation without going back", async () => {
    const { history, overlays, entry } = setup()
    entry("create")
    overlays.opened("create")
    await settle()
    overlays.release("create")
    overlays.closed("create")
    await settle()
    expect(history.location.state.__TSR_index).toBe(1)

    history.back()
    await settle()
    expect(history.location.state.__TSR_index).toBe(0)
  })

  it("does nothing while inactive", async () => {
    const { history, overlays, entry } = setup()
    overlays.setActive(false)
    entry("more")
    overlays.opened("more")
    await settle()
    expect(history.location.state.__TSR_index).toBe(0)
    expect(overlays.backFrom("more")).toBe(false)
  })
})

/** A window whose history keeps native entries the way a browser does, for
 *  TanStack's browser history, which batches its writes. */
function fakeWindow(path: string) {
  const entries: { url: string; state: unknown }[] = [{ url: path, state: null }]
  let index = 0
  const listeners = new Set<() => void>()
  const go = (delta: number) => {
    setTimeout(() => {
      const next = index + delta
      if (next < 0 || next >= entries.length) return
      index = next
      for (const listener of listeners) listener()
    }, 0)
  }
  const win = {
    history: {
      get state() {
        return entries[index].state
      },
      get length() {
        return entries.length
      },
      pushState(state: unknown, _title: string, url?: string) {
        entries.splice(index + 1, entries.length, { url: url ?? entries[index].url, state })
        index += 1
      },
      replaceState(state: unknown, _title: string, url?: string) {
        entries[index] = { url: url ?? entries[index].url, state }
      },
      go,
      back: () => go(-1),
      forward: () => go(1),
    },
    get location() {
      return new URL(entries[index].url, "http://localhost")
    },
    addEventListener(type: string, listener: () => void) {
      if (type === "popstate") listeners.add(listener)
    },
    removeEventListener(type: string, listener: () => void) {
      if (type === "popstate") listeners.delete(listener)
    },
  }
  return win as unknown as Window
}

describe("createOverlayHistory on the browser history", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([
    ["", false],
    [" with a blocker mounted", true],
  ])(
    "gives each overlay opened in one commit a browser entry of its own%s",
    async (_, withBlocker) => {
      const win = fakeWindow("/map")
      const history = createBrowserHistory({ window: win })
      if (withBlocker) {
        // TanStack asks blockers only where a document exists.
        vi.stubGlobal("document", {})
        history.block({ blockerFn: () => false })
      }
      const overlays = createOverlayHistory(history)
      overlays.setActive(true)
      const stop = overlays.start()
      const closeLayers = vi.fn(() => overlays.closed("layers"))
      const closeDetail = vi.fn(() => overlays.closed("detail"))
      overlays.register("layers", false, closeLayers)
      overlays.register("detail", false, closeDetail)

      overlays.opened("layers")
      overlays.opened("detail")
      await settle()
      expect(win.history.length).toBe(3)

      history.back()
      await settle()
      expect(closeDetail).toHaveBeenCalledOnce()
      expect(closeLayers).not.toHaveBeenCalled()
      expect(history.location.state.overlay).toBe("layers")
      stop()
      history.destroy()
    },
  )
})
