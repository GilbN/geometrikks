import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Page } from "@playwright/test"
import type { Chapter } from "./director"

type Frame = { file: string; t: number }

export type Screencast = {
  /** Seconds since the epoch when frames started counting; chapters measure from here. */
  startedAt: number
  stop(extra: {
    chapters: Chapter[]
    poster?: number | null
  }): Promise<{ end: number; frames: number }>
}

/** Chrome's screencast at every frame the compositor makes, written as JPEGs with their real times. */
export async function startScreencast(page: Page, dir: string): Promise<Screencast> {
  mkdirSync(dir, { recursive: true })
  const cdp = await page.context().newCDPSession(page)
  const viewport = page.viewportSize() ?? { width: 1280, height: 720 }
  const scale = await page.evaluate(() => window.devicePixelRatio)
  const frames: Frame[] = []
  const startedAt = Date.now() / 1000
  cdp.on("Page.screencastFrame", (frame) => {
    const t = Math.max(0, (frame.metadata.timestamp ?? Date.now() / 1000) - startedAt)
    const previous = frames.at(-1)
    const file = `${String(frames.length + 1).padStart(6, "0")}.jpg`
    // Out-of-order stamps would make a negative hold in the encoder; keep the order frames arrive in.
    frames.push({ file, t: previous && t < previous.t ? previous.t : t })
    writeFileSync(join(dir, file), Buffer.from(frame.data, "base64"))
    void cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => undefined)
  })
  await cdp.send("Page.startScreencast", {
    format: "jpeg",
    quality: 90,
    everyNthFrame: 1,
    maxWidth: Math.round(viewport.width * scale),
    maxHeight: Math.round(viewport.height * scale),
  })
  return {
    startedAt,
    async stop({ chapters, poster = null }) {
      await cdp.send("Page.stopScreencast").catch(() => undefined)
      await cdp.detach().catch(() => undefined)
      if (!frames.length) throw new Error(`the screencast delivered no frames into ${dir}`)
      // Frames keep arriving until the stop lands, so the end can be no earlier than the last one.
      const end = Math.max(Date.now() / 1000 - startedAt, frames[frames.length - 1].t + 1 / 60)
      writeFileSync(join(dir, "frames.json"), JSON.stringify({ frames, end, poster, chapters }))
      return { end, frames: frames.length }
    },
  }
}
