import type { Locator, Page } from "@playwright/test"

export type Chapter = { label: string; start: number }
export type PointerKind = "mouse" | "touch"

/** How long a glide takes: longer for longer moves, never snappier than 400 ms or slower than 700 ms. */
export function glideMs(distance: number): number {
  return Math.min(700, Math.max(400, 300 + distance * 0.5))
}

export function easeInOut(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2
}

const FRAME_MS = 16
const CLICK_REST_MS = 150

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Moves through a clip the way a person would: glides to a target, rests, clicks or taps, types at a
 * human pace, and records where each chapter starts on the screencast's clock.
 */
export class Director {
  private x: number
  private y: number
  private origin = 0
  private readonly marks: Chapter[] = []

  constructor(
    private readonly page: Page,
    readonly kind: PointerKind,
    private readonly clock: () => number = () => Date.now() / 1000,
  ) {
    const size = typeof page.viewportSize === "function" ? page.viewportSize() : null
    this.x = (size?.width ?? 800) / 2
    this.y = (size?.height ?? 600) / 2
  }

  /** `origin` is the screencast's start, in seconds on the same clock. */
  start(origin: number): void {
    this.origin = origin
  }

  chapter(label: string): void {
    this.marks.push({ label, start: Math.round((this.clock() - this.origin) * 1000) / 1000 })
  }

  chapters(): Chapter[] {
    return [...this.marks]
  }

  async glideTo(x: number, y: number): Promise<void> {
    const distance = Math.hypot(x - this.x, y - this.y)
    const steps = Math.max(1, Math.round(glideMs(distance) / FRAME_MS))
    const fromX = this.x
    const fromY = this.y
    for (let step = 1; step <= steps; step++) {
      const eased = easeInOut(step / steps)
      this.x = fromX + (x - fromX) * eased
      this.y = fromY + (y - fromY) * eased
      await this.page.mouse.move(this.x, this.y)
      await sleep(FRAME_MS)
    }
  }

  /** Lists re-render while they load, so a target can detach between finding it and measuring it. */
  private async centre(target: Locator): Promise<{ x: number; y: number }> {
    let last: unknown
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await target.waitFor({ state: "visible", timeout: 30_000 })
        await target.scrollIntoViewIfNeeded({ timeout: 5_000 })
        const box = await target.boundingBox({ timeout: 5_000 })
        if (box) return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      } catch (error) {
        last = error
      }
      await sleep(200)
    }
    throw new Error(`no box for ${target.toString()}: ${String(last)}`)
  }

  async glide(target: Locator): Promise<void> {
    const { x, y } = await this.centre(target)
    await this.glideTo(x, y)
  }

  async click(target: Locator): Promise<void> {
    await this.glide(target)
    await sleep(CLICK_REST_MS)
    await this.page.mouse.down()
    await this.page.mouse.up()
  }

  async tap(target: Locator): Promise<void> {
    const { x, y } = await this.centre(target)
    await sleep(CLICK_REST_MS)
    await this.page.touchscreen.tap(x, y)
  }

  /** A press: a click with the pointer, a tap on a phone. */
  async press(target: Locator): Promise<void> {
    if (this.kind === "touch") await this.tap(target)
    else await this.click(target)
  }

  /** Drags across the page, for drag-to-zoom on a chart. */
  async drag(fromX: number, fromY: number, toX: number, toY: number): Promise<void> {
    await this.glideTo(fromX, fromY)
    await sleep(CLICK_REST_MS)
    await this.page.mouse.down()
    await this.glideTo(toX, toY)
    await this.page.mouse.up()
  }

  async type(text: string): Promise<void> {
    for (let index = 0; index < text.length; index++) {
      await this.page.keyboard.type(text.charAt(index))
      await sleep(80 + ((index * 37) % 41))
    }
  }

  /** A shortcut, shown as a key cap near the bottom edge since a key press is otherwise invisible. */
  async keys(keys: string, label = keys): Promise<void> {
    await this.page.evaluate(
      (text) => (window as unknown as { __clipKeys?: (t: string) => void }).__clipKeys?.(text),
      label,
    )
    await sleep(250)
    await this.page.keyboard.press(keys)
  }

  /** Scrolls by `dy` px; on a phone the touch circle follows the swipe. */
  async scroll(dy: number, ms = 600): Promise<void> {
    const steps = Math.max(1, Math.round(ms / FRAME_MS))
    const size = this.page.viewportSize()
    const x = (size?.width ?? 400) * 0.6
    const startY = (size?.height ?? 800) * 0.65
    let done = 0
    for (let step = 1; step <= steps; step++) {
      const target = dy * easeInOut(step / steps)
      const delta = target - done
      done = target
      if (this.kind === "touch") {
        // A touch page ignores wheel events, so the nearest scrollable box under the finger moves instead.
        await this.page.evaluate(
          ([px, py, phase, by]) => {
            const view = window as unknown as {
              __clipTouch?: (x: number, y: number, p: string) => void
            }
            view.__clipTouch?.(px as number, py as number, phase as string)
            let box = document.elementFromPoint(px as number, py as number) as HTMLElement | null
            while (
              box &&
              !(
                box.scrollHeight > box.clientHeight &&
                /auto|scroll/.test(getComputedStyle(box).overflowY)
              )
            ) {
              box = box.parentElement
            }
            ;(box ?? document.scrollingElement)?.scrollBy(0, by as number)
          },
          [x, startY - done * 0.4, step === steps ? "end" : step === 1 ? "start" : "move", delta],
        )
      } else {
        await this.page.mouse.wheel(0, delta)
      }
      await sleep(FRAME_MS)
    }
  }

  async dwell(ms: number): Promise<void> {
    await sleep(ms)
  }
}
