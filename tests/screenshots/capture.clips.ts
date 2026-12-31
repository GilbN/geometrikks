import { readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { expect, test, type Page } from "@playwright/test"
import { emulateSafeAreas } from "../browser/safe-areas"
import { attackClip } from "./clips/attack"
import { Director } from "./clips/director"
import { GPU_ARGS } from "./clips/gpu"
import { installPointer } from "./clips/pointer"
import { startScreencast, type Screencast } from "./clips/screencast"
import { tourClip } from "./clips/tour"
import { SentReports, installRoutes, login } from "./routes"
import type { CapturePlan, PlannedTake } from "./scenes"
import { prepareContext } from "./stabilize"

const plan = JSON.parse(readFileSync(process.env.SHOTS_PLAN!, "utf8")) as CapturePlan

export type ClipContext = {
  page: Page
  director: Director
  take: PlannedTake
  sent: SentReports
  /** Starts the recording once the first screen is ready; every frame before it stays out of the clip. */
  record: () => Promise<void>
  /** Marks the current moment as the poster frame. */
  poster: () => void
}

export type ClipScript = (clip: ClipContext) => Promise<void>

const SCRIPTS: Record<PlannedTake["clip"], ClipScript> = {
  "tour-clip": tourClip,
  "attack-clip": attackClip,
}

test.use({ launchOptions: { args: GPU_ARGS } })

for (const take of plan.clips) {
  test(take.name, { tag: "@clip" }, async ({ browser }) => {
    test.setTimeout(300_000)
    const frames = join(take.params.framesDir, take.name)
    // A retry starts over, so a half-recorded first attempt never mixes in.
    rmSync(frames, { recursive: true, force: true })
    const { viewport } = take
    const context = await browser.newContext({
      baseURL: plan.baseUrl,
      viewport: { width: viewport.width, height: viewport.height },
      deviceScaleFactor: viewport.deviceScaleFactor,
      isMobile: viewport.isMobile,
      hasTouch: viewport.isMobile,
      colorScheme: "dark",
      serviceWorkers: "block",
      reducedMotion: "no-preference",
      // As in the stills: the app trusts 127.0.0.1 as a proxy, and this TEST-NET-1 address is outside every DROP fixture.
      extraHTTPHeaders: { "X-Forwarded-For": "192.0.2.10" },
    })
    let cast: Screencast | null = null
    try {
      await prepareContext(context, "dark")
      await installPointer(context, viewport.isMobile ? "touch" : "mouse")
      const sent = new SentReports(take.params.attackers)
      const refused = await installRoutes(context, plan, {
        esri: take.clip !== "attack-clip",
        sent,
      })
      const page = await context.newPage()
      if (viewport.safeArea) await emulateSafeAreas(page, viewport.safeArea)
      await login(page)
      const director = new Director(page, viewport.isMobile ? "touch" : "mouse")
      let posterAt: number | null = null
      await SCRIPTS[take.clip]({
        page,
        director,
        take,
        sent,
        record: async () => {
          cast = await startScreencast(page, frames)
          director.start(cast.startedAt)
        },
        poster: () => {
          if (cast) posterAt = Date.now() / 1000 - cast.startedAt
        },
      })
      if (!cast) throw new Error(`${take.name} never started recording`)
      const chapters = director.chapters()
      const recorded = await (cast as Screencast).stop({
        chapters,
        poster: posterAt,
      })
      cast = null
      const labels = chapters.map((chapter) => chapter.label)
      // Phone cuts omit desktop actions. The shared chapter buttons match the cuts by label.
      const expected =
        take.cut === "phone"
          ? take.chapters.filter((label) => labels.includes(label))
          : take.chapters
      expect(labels).toEqual(expected)
      console.log(`${take.name}: ${recorded.frames} frames over ${recorded.end.toFixed(1)} s`)
      expect(refused, "requests to hosts other than the app, OpenFreeMap and Esri").toEqual([])
    } finally {
      await context.close()
    }
  })
}
