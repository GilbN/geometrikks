import type { BrowserContext } from "@playwright/test"
import type { PointerKind } from "./director"

/**
 * Runs in the page. Headless Chromium draws no cursor and the screencast would not carry one, so the
 * clip draws its own: an arrow (a hand over links, an I-beam over text fields) with a ring on each
 * click, or a touch circle on a phone, plus a key cap for shortcuts.
 */
function overlay(kind: PointerKind): void {
  const ARROW =
    '<svg width="28" height="28" viewBox="0 0 22 22"><path d="M3 2 L3 18 L7.5 13.8 L10.4 20 L13.2 18.8 L10.4 12.7 L16.5 12.7 Z" fill="#fff" stroke="#111" stroke-width="1.4" stroke-linejoin="round"/></svg>'
  const HAND =
    '<svg width="28" height="28" viewBox="0 0 22 22"><path d="M8 3.2c0-1 1.6-1 1.6 0V10l.4-.1V8.6c0-1 1.6-1 1.6 0V10l.4-.1V9.4c0-1 1.6-1 1.6 0v1l.4-.1c0-1 1.6-1 1.6 0v4.5c0 2.6-1.8 4.7-4.4 4.7h-1.2c-1.5 0-2.6-.6-3.4-1.8L4.3 13c-.6-.9.6-1.9 1.4-1.1L8 14V3.2Z" fill="#fff" stroke="#111" stroke-width="1.3" stroke-linejoin="round"/></svg>'
  const BEAM =
    '<svg width="28" height="28" viewBox="0 0 22 22"><path d="M8 3h2.5c.5 0 .5.4.5.6V18.4c0 .2 0 .6-.5.6H8M14 3h-2.5c-.5 0-.5.4-.5.6M14 19h-2.5c-.5 0-.5-.4-.5-.6" fill="none" stroke="#fff" stroke-width="3"/><path d="M8 3h2.5c.5 0 .5.4.5.6V18.4c0 .2 0 .6-.5.6H8M14 3h-2.5c-.5 0-.5.4-.5.6M14 19h-2.5c-.5 0-.5-.4-.5-.6" fill="none" stroke="#111" stroke-width="1.3"/></svg>'
  const css = `
    #__clip-layer{position:fixed;inset:0;margin:0;padding:0;border:0;background:transparent;pointer-events:none;
      width:100vw;height:100vh;max-width:none;max-height:none;overflow:visible;z-index:2147483647}
    #__clip-pointer{position:fixed;left:0;top:0;width:28px;height:28px;transform:translate(-100px,-100px);
      filter:drop-shadow(0 1px 2px rgb(0 0 0 / 45%))}
    .__clip-ring{position:fixed;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;
      border:2px solid rgb(255 255 255 / 85%);box-shadow:0 0 0 1px rgb(0 0 0 / 35%);animation:__clip-ring .45s ease-out forwards}
    @keyframes __clip-ring{from{transform:scale(.45);opacity:1}to{transform:scale(1.25);opacity:0}}
    .__clip-touch{position:fixed;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;
      background:rgb(255 255 255 / 38%);border:1.5px solid rgb(255 255 255 / 75%);transition:opacity .3s}
    #__clip-keys{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);padding:6px 12px;border-radius:9px;
      font:600 15px/1.2 ui-sans-serif,system-ui,sans-serif;color:#fff;background:rgb(17 24 32 / 86%);
      border:1px solid rgb(255 255 255 / 25%);box-shadow:0 6px 18px rgb(0 0 0 / 40%);opacity:0;transition:opacity .2s}
  `
  const mount = () => {
    const style = document.createElement("style")
    style.textContent = css
    const layer = document.createElement("div")
    layer.id = "__clip-layer"
    // A popover sits in the top layer, above dialogs and other popovers, once re-shown after them.
    layer.setAttribute("popover", "manual")
    const pointer = document.createElement("div")
    pointer.id = "__clip-pointer"
    pointer.innerHTML = ARROW
    if (kind === "touch") pointer.style.display = "none"
    const keys = document.createElement("div")
    keys.id = "__clip-keys"
    layer.append(style, pointer, keys)
    document.documentElement.append(layer)
    const raise = () => {
      try {
        if (layer.matches(":popover-open")) layer.hidePopover()
        layer.showPopover()
      } catch {
        layer.style.position = "fixed"
      }
    }
    raise()
    document.addEventListener("toggle", (event) => event.target !== layer && raise(), true)
    new MutationObserver(() => {
      if (layer.parentNode !== document.documentElement) document.documentElement.append(layer)
      raise()
    }).observe(document.body, { childList: true })

    let shape = ""
    const setShape = (next: string) => {
      if (next === shape) return
      shape = next
      pointer.innerHTML = next === "hand" ? HAND : next === "beam" ? BEAM : ARROW
      pointer.style.marginLeft = next === "hand" ? "-9px" : next === "beam" ? "-14px" : "0"
      pointer.style.marginTop = next === "beam" ? "-14px" : "0"
    }
    if (kind === "mouse") {
      document.addEventListener(
        "mousemove",
        (event) => {
          pointer.style.transform = `translate(${event.clientX}px, ${event.clientY}px)`
          const under = document.elementFromPoint(event.clientX, event.clientY)
          const cursor = under ? getComputedStyle(under).cursor : "auto"
          const typing = under instanceof HTMLInputElement || under instanceof HTMLTextAreaElement
          setShape(cursor === "pointer" ? "hand" : cursor === "text" || typing ? "beam" : "arrow")
        },
        true,
      )
      document.addEventListener(
        "mousedown",
        (event) => {
          const ring = document.createElement("div")
          ring.className = "__clip-ring"
          ring.style.left = `${event.clientX}px`
          ring.style.top = `${event.clientY}px`
          layer.append(ring)
          setTimeout(() => ring.remove(), 600)
        },
        true,
      )
    }
    let circle: HTMLDivElement | null = null
    const touch = (x: number, y: number, phase: string) => {
      if (!circle) {
        circle = document.createElement("div")
        circle.className = "__clip-touch"
        layer.append(circle)
      }
      circle.style.opacity = "1"
      circle.style.left = `${x}px`
      circle.style.top = `${y}px`
      if (phase === "end") {
        const done = circle
        circle = null
        setTimeout(() => (done.style.opacity = "0"), 120)
        setTimeout(() => done.remove(), 500)
      }
    }
    if (kind === "touch") {
      document.addEventListener(
        "touchstart",
        (event) => touch(event.touches[0].clientX, event.touches[0].clientY, "start"),
        true,
      )
      document.addEventListener(
        "touchmove",
        (event) => touch(event.touches[0].clientX, event.touches[0].clientY, "move"),
        true,
      )
      document.addEventListener(
        "touchend",
        (event) => touch(event.changedTouches[0].clientX, event.changedTouches[0].clientY, "end"),
        true,
      )
    }
    let keysTimer = 0
    Object.assign(window, {
      __clipTouch: touch,
      __clipKeys: (label: string) => {
        keys.textContent = label
        keys.style.opacity = "1"
        clearTimeout(keysTimer)
        keysTimer = window.setTimeout(() => (keys.style.opacity = "0"), 900)
      },
    })
  }
  if (document.body) mount()
  else document.addEventListener("DOMContentLoaded", mount, { once: true })
}

export async function installPointer(context: BrowserContext, kind: PointerKind): Promise<void> {
  await context.addInitScript(overlay, kind)
}
