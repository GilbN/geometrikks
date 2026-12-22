import type { MouseEvent } from "react"
import { afterEach, describe, expect, it, vi } from "vite-plus/test"
import { rowActivation, stopRowActivation } from "./row-activation"

const inside = { id: "cell text", closest: () => null }
const portaled = { id: "drawer item" }
const row = {
  contains: (node: unknown) =>
    node === inside || (node as { closest?: unknown } | null)?.closest !== undefined,
}

function click(
  selection: { isCollapsed: boolean; anchorNode: unknown } | null,
  target: unknown = inside,
) {
  vi.stubGlobal("window", { getSelection: () => selection })
  const open = vi.fn()
  rowActivation<HTMLTableRowElement>(open).onClick({
    currentTarget: row,
    target,
  } as unknown as MouseEvent<HTMLTableRowElement>)
  return open
}

afterEach(() => {
  vi.unstubAllGlobals()
})

function stopClick(target: unknown) {
  const stopPropagation = vi.fn()
  stopRowActivation.onClick({
    currentTarget: row,
    target,
    stopPropagation,
  } as unknown as MouseEvent)
  return stopPropagation
}

describe("stopRowActivation", () => {
  it("stops clicks on the wrapped control", () => {
    expect(stopClick(inside)).toHaveBeenCalledOnce()
  })

  it("lets clicks from portaled content reach the document", () => {
    expect(stopClick(portaled)).not.toHaveBeenCalled()
  })
})

describe("rowActivation", () => {
  it("leaves a tap on a badge hint to the hint", () => {
    const badgeHint = {
      closest: (selector: string) => (selector === "[data-badge-hint]" ? {} : null),
    }
    expect(click({ isCollapsed: true, anchorNode: inside }, badgeHint)).not.toHaveBeenCalled()
  })

  it("opens on a plain click", () => {
    expect(click({ isCollapsed: true, anchorNode: inside })).toHaveBeenCalledOnce()
  })

  it("does not open when the click ends a text selection inside the row", () => {
    expect(click({ isCollapsed: false, anchorNode: inside })).not.toHaveBeenCalled()
  })

  it("ignores clicks that bubble from a menu or drawer outside the row", () => {
    expect(click({ isCollapsed: true, anchorNode: null }, portaled)).not.toHaveBeenCalled()
  })

  it("opens when the selection sits elsewhere on the page", () => {
    expect(click({ isCollapsed: false, anchorNode: { id: "other" } })).toHaveBeenCalledOnce()
  })
})

it("allows Shift-click over selected text and ignores a held activation key", () => {
  vi.stubGlobal("window", { getSelection: () => ({ isCollapsed: false, anchorNode: inside }) })
  const toggle = vi.fn()
  const handlers = rowActivation<HTMLTableRowElement>(vi.fn(), toggle)
  handlers.onClick({
    currentTarget: row,
    target: inside,
    shiftKey: true,
  } as unknown as MouseEvent<HTMLTableRowElement>)
  handlers.onKeyDown({
    currentTarget: row,
    target: row,
    repeat: true,
    key: " ",
    preventDefault: vi.fn(),
  } as unknown as React.KeyboardEvent<HTMLTableRowElement>)
  expect(toggle.mock.calls).toEqual([[true]])
})
