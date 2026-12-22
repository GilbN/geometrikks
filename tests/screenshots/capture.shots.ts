import { readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "@playwright/test"
import { emulateSafeAreas } from "../browser/safe-areas"
import { installRoutes, login } from "./routes"
import { SCENE_STORAGE, STAGES, onMap, type CapturePlan } from "./scenes"
import { hideChrome, prepareContext, settle } from "./stabilize"

const plan = JSON.parse(readFileSync(process.env.SHOTS_PLAN!, "utf8")) as CapturePlan

for (const shot of plan.shots) {
  if (!(shot.scene in STAGES)) throw new Error(`unknown scene: ${shot.scene}`)
}

for (const shot of plan.shots) {
  test(shot.name, { tag: shot.live ? "@live" : undefined }, async ({ browser }) => {
    const { viewport } = shot
    const context = await browser.newContext({
      baseURL: plan.baseUrl,
      viewport: { width: viewport.width, height: viewport.height },
      deviceScaleFactor: viewport.deviceScaleFactor,
      isMobile: viewport.isMobile,
      hasTouch: viewport.isMobile,
      colorScheme: shot.theme,
      serviceWorkers: "block",
      // The app trusts 127.0.0.1 as a proxy, so "Your IP" shows this TEST-NET-1 address, outside every DROP fixture range.
      extraHTTPHeaders: { "X-Forwarded-For": "192.0.2.10" },
    })
    try {
      await prepareContext(context, shot.theme)
      const storage = SCENE_STORAGE[shot.scene]
      if (storage) {
        await context.addInitScript((entries) => {
          for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value)
        }, storage)
      }
      const refused = await installRoutes(context, plan, {
        esri: shot.scene === "satellite",
        crowdsecOnly: shot.scene === "banned-inspector",
      })
      const page = await context.newPage()
      if (viewport.safeArea) await emulateSafeAreas(page, viewport.safeArea)
      if (shot.scene !== "login") await login(page)
      await page.goto(shot.path)
      await STAGES[shot.scene](page, shot)
      await settle(page, { map: onMap(shot), live: shot.live })
      await hideChrome(page)
      await page.screenshot({
        path: join(plan.pngDir, `${shot.name}.png`),
        animations: shot.live ? "allow" : "disabled",
        caret: "hide",
        scale: "device",
      })
      expect(
        refused,
        "requests to hosts other than the app and CARTO, or AbuseIPDB calls the browser does not answer",
      ).toEqual([])
    } finally {
      await context.close()
    }
  })
}
