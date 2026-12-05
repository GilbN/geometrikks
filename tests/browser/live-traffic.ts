import type { Page, Response } from "@playwright/test"

const MINUTE_MS = 60_000
/** 52 to 71 a minute, so the chart has a shape and a known range. */
const SERIES = Array.from({ length: 32 }, (_, index) => 52 + ((index * 7) % 20))

export type LiveTrafficStage = {
  rate: boolean
  series: boolean
  logparserDisabled?: boolean
}

/** Routes /health and /api/v1/instances so the sidebar sees one healthy agent.
 *  Calling it again replaces the earlier fixture. */
export async function stageLiveTraffic(page: Page, stage: LiveTrafficStage): Promise<void> {
  await page.unroute("**/health")
  await page.unroute("**/api/v1/instances")

  await page.route("**/health", async (route) => {
    const response = await route.fetch()
    const health = await response.json()
    health.status = "healthy"
    health.advisories = []
    if (stage.logparserDisabled) {
      health.ingestion = { ...health.ingestion, running: false, status: "disabled" }
    }
    return route.fulfill({ response, json: health })
  })

  await page.route("**/api/v1/instances", async (route) => {
    const response = await route.fetch()
    const instances = await response.json()
    const checkedAt: string = instances.checkedAt
    const until = new Date(Math.floor(Date.parse(checkedAt) / MINUTE_MS) * MINUTE_MS).toISOString()
    instances.instances = [
      {
        appVersion: "0.0.0",
        bootId: "live-traffic-fixture",
        checkingIn: true,
        health: null,
        instanceName: "edge-agent",
        isSelf: false,
        lastSeen: checkedAt,
        mode: "agent",
        problems: [],
        schemaRevision: "head",
        serverLocations: [],
        startedAt: checkedAt,
        status: "ok",
        payload: {
          written5M: stage.rate ? 320 : null,
          ...(stage.series && { writtenPerMinute: SERIES, writtenPerMinuteUntil: until }),
        },
      },
    ]
    return route.fulfill({ response, json: instances })
  })
}

/** Refetches the shell's queries now instead of at the next poll, and
 *  returns their responses once the sidebar has rendered them. */
export async function refetchShell(page: Page): Promise<{ health: Response; instances: Response }> {
  const answered = (pathname: string) =>
    page.waitForResponse((response) => new URL(response.url()).pathname === pathname)
  const [health, instances] = await Promise.all([
    answered("/health"),
    answered("/api/v1/instances"),
    // TanStack Query listens on window, so the event has to bubble up to it.
    page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true }))),
  ])
  await Promise.all([health.finished(), instances.finished()])
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  )
  return { health, instances }
}
