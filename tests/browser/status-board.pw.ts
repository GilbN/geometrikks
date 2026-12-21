import { expect, test, type Page } from "@playwright/test"

test.use({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" })

type CrowdsecStatus = {
  enabled: boolean
  writeEnabled: boolean
  lapiReachable: boolean
  liveUpdates: boolean
}

/** Logs in and answers the CrowdSec status with `crowdsec`, which a test can
 *  change between polls. */
async function open(page: Page, crowdsec: { status: CrowdsecStatus; delayMs?: number }) {
  const password = process.env.SMOKE_ADMIN_PASSWORD ?? process.env.APP_ADMIN_PASSWORD
  if (!password) throw new Error("Administrator credentials are required")
  const username = process.env.SMOKE_ADMIN_USER ?? process.env.APP_ADMIN_USER ?? "admin"
  expect(
    (await page.request.post("/api/v1/auth/login", { data: { username, password } })).ok(),
  ).toBe(true)
  // Pins every row the server could make amber, so only the staged problem shows.
  await page.route("**/health", async (route) => {
    const health = await (await route.fetch()).json()
    health.status = "healthy"
    health.advisories = []
    health.geoip.available = true
    health.ingestion = {
      ...health.ingestion,
      status: "running",
      running: true,
      unavailableSources: [],
      missingFiles: [],
    }
    return route.fulfill({ json: health })
  })
  await page.route("**/api/v1/crowdsec/status", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, crowdsec.delayMs ?? 0))
    return route.fulfill({ json: crowdsec.status })
  })
  await page.route("**/api/v1/instances", (route) =>
    route.fulfill({
      json: { checkedAt: new Date().toISOString(), head: null, instances: [] },
    }),
  )
  await page.route("**/api/v1/logs/tail**", (route) => route.fulfill({ json: { records: [] } }))
  await page.route("**/api/v1/system/scheduler/jobs", async (route) => {
    const body = await (await route.fetch()).json()
    for (const job of body.jobs) {
      if (job.lastStatus === "error" || job.lastStatus === "missed") job.lastStatus = "success"
    }
    return route.fulfill({ json: body })
  })
  await page.goto("/settings/status")
  await expect(page.getByTestId("status-board")).toBeVisible()
}

const reachable: CrowdsecStatus = {
  enabled: true,
  writeEnabled: false,
  lapiReachable: true,
  liveUpdates: true,
}
const unreachable: CrowdsecStatus = { ...reachable, lapiReachable: false }

function row(page: Page, id: string) {
  return page.locator(`[data-row="${id}"]`)
}

function toggle(page: Page, id: string) {
  return row(page, id).locator("button[aria-expanded]").first()
}

test("each row is a disclosure that opens from a click and from the keyboard", async ({ page }) => {
  await open(page, { status: reachable })
  // Ingestion starts open.
  const ingestion = toggle(page, "ingestion")
  await expect(ingestion).toHaveAttribute("aria-expanded", "true")
  await expect(row(page, "ingestion").getByText("Parsed lines")).toBeVisible()
  await ingestion.click()
  await expect(ingestion).toHaveAttribute("aria-expanded", "false")
  await ingestion.click()
  await expect(ingestion).toHaveAttribute("aria-expanded", "true")

  const database = toggle(page, "database")
  await database.focus()
  await page.keyboard.press("Enter")
  await expect(database).toHaveAttribute("aria-expanded", "true")
  await page.keyboard.press("Space")
  await expect(database).toHaveAttribute("aria-expanded", "false")
})

test("Expand all follows individual row changes and keeps keyboard focus", async ({ page }) => {
  // Server locations can add a row after the board first appears.
  await page.route("**/api/v1/geo-locations/server-locations", (route) =>
    route.fulfill({ json: { default: null, locations: [] } }),
  )
  await open(page, { status: reachable })
  const expand = page.getByRole("button", { name: "Expand all" })
  const collapse = page.getByRole("button", { name: "Collapse all" })
  const rows = page.locator('[data-row] [data-slot="collapsible-trigger"]')
  const count = await rows.count()
  await expand.press("Enter")
  await expect(collapse).toBeFocused()
  await expect(rows.and(page.locator('[aria-expanded="true"]'))).toHaveCount(count)
  const database = toggle(page, "database")
  await database.click()
  await expect(expand).toBeVisible()
  await database.click()
  await collapse.click()
  await expect(rows.and(page.locator('[aria-expanded="false"]'))).toHaveCount(count)
})

test("a problem row opens by itself, moves to the top and makes the verdict Degraded", async ({
  page,
}) => {
  await open(page, { status: unreachable })
  const first = page.locator("[data-row]").first()
  await expect(first).toHaveAttribute("data-row", "crowdsec")
  await expect(first).toHaveAttribute("data-tone", "red")
  await expect(toggle(page, "crowdsec")).toHaveAttribute("aria-expanded", "true")
  await expect(row(page, "crowdsec").getByText("LAPI unreachable")).toBeVisible()
  await expect(
    row(page, "crowdsec").getByText(
      "Viewing and managing bans is unavailable until the LAPI answers.",
    ),
  ).toBeVisible()
  await expect(page.getByRole("status").filter({ hasText: "Degraded" })).toBeVisible()
  await expect(page.getByText(/^1 of \d+ components is not operational\.$/)).toBeVisible()
})

test("a closed problem row stays closed when the page checks again", async ({ page }) => {
  await open(page, { status: unreachable })
  const crowdsec = toggle(page, "crowdsec")
  await expect(crowdsec).toHaveAttribute("aria-expanded", "true")
  await crowdsec.click()
  await expect(crowdsec).toHaveAttribute("aria-expanded", "false")
  const reread = page.waitForResponse("**/api/v1/crowdsec/status")
  await page.getByRole("button", { name: "Check now" }).click()
  await reread
  await expect(page.getByRole("button", { name: "Check now" })).not.toHaveAttribute(
    "aria-disabled",
    "true",
  )
  await expect(crowdsec).toHaveAttribute("aria-expanded", "false")
  await expect(page.locator("[data-row]").first()).toHaveAttribute("data-row", "crowdsec")
})

test("Check now reads the state again and the recovered row goes back in place", async ({
  page,
}) => {
  // The pointer stays on Check now, so only the forced update can move the row.
  const crowdsec: { status: CrowdsecStatus; delayMs?: number } = { status: unreachable }
  await open(page, crowdsec)
  await expect(page.locator("[data-row]").first()).toHaveAttribute("data-row", "crowdsec")

  crowdsec.status = reachable
  // The slowest answer is the one that changed, as with a LAPI that takes its time.
  crowdsec.delayMs = 1500
  const reread = page.waitForResponse("**/api/v1/crowdsec/status")
  await page.getByRole("button", { name: "Check now" }).click()
  await reread
  await expect(row(page, "crowdsec").getByText("LAPI reachable")).toBeVisible()
  await expect(page.locator("[data-row]").first()).toHaveAttribute("data-row", "ingestion")
  await expect(toggle(page, "crowdsec")).toHaveAttribute("aria-expanded", "false")
  await expect(page.getByRole("status").filter({ hasText: "Healthy" })).toBeVisible()
})

test("a check that never answers does not hide the board", async ({ page }) => {
  const password = process.env.SMOKE_ADMIN_PASSWORD ?? process.env.APP_ADMIN_PASSWORD
  if (!password) throw new Error("Administrator credentials are required")
  const username = process.env.SMOKE_ADMIN_USER ?? process.env.APP_ADMIN_USER ?? "admin"
  expect(
    (await page.request.post("/api/v1/auth/login", { data: { username, password } })).ok(),
  ).toBe(true)
  // Never answered: the board must still show after its wait.
  await page.route("**/api/v1/instances", () => {})
  await page.goto("/settings/status")
  await expect(page.getByTestId("status-board")).toBeVisible({ timeout: 10_000 })
  // Check now stops waiting on the hung request and becomes usable again.
  const checkNow = page.getByRole("button", { name: "Check now" })
  await checkNow.click()
  await expect(checkNow).toHaveAttribute("aria-disabled", "true")
  await expect(checkNow).not.toHaveAttribute("aria-disabled", "true", { timeout: 15_000 })
})

test("a UI-only head shows agent ingestion counters and sources on the Ingestion row", async ({
  page,
}) => {
  const password = process.env.SMOKE_ADMIN_PASSWORD ?? process.env.APP_ADMIN_PASSWORD
  if (!password) throw new Error("Administrator credentials are required")
  const username = process.env.SMOKE_ADMIN_USER ?? process.env.APP_ADMIN_USER ?? "admin"
  expect(
    (await page.request.post("/api/v1/auth/login", { data: { username, password } })).ok(),
  ).toBe(true)

  const now = new Date()
  const startedAt = new Date(now.getTime() - 2 * 60 * 60_000).toISOString()
  const lastEventAt = new Date(now.getTime() - 8_000).toISOString()
  await page.route("**/health", async (route) => {
    const health = await (await route.fetch()).json()
    health.status = "healthy"
    health.advisories = []
    health.geoip.available = true
    health.ingestion = {
      ...health.ingestion,
      status: "disabled",
      running: false,
      parsedLines: 0,
      pendingRecords: 0,
      missingFiles: [],
      unavailableSources: [],
      lastRecordAt: null,
    }
    return route.fulfill({ json: health })
  })
  await page.route("**/api/v1/crowdsec/status", (route) => route.fulfill({ json: reachable }))
  await page.route("**/api/v1/logs/tail**", (route) => route.fulfill({ json: { records: [] } }))
  await page.route("**/api/v1/system/scheduler/jobs", async (route) => {
    const body = await (await route.fetch()).json()
    for (const job of body.jobs) {
      if (job.lastStatus === "error" || job.lastStatus === "missed") job.lastStatus = "success"
    }
    return route.fulfill({ json: body })
  })
  await page.route("**/api/v1/instances", (route) =>
    route.fulfill({
      json: {
        checkedAt: now.toISOString(),
        head: { instanceName: "nostromo-head", appVersion: "0.28.0", schemaRevision: "0026" },
        instances: [
          {
            instanceName: "nostromo-agent",
            mode: "agent",
            appVersion: "0.28.0",
            schemaRevision: "0026",
            bootId: "agent-boot-1",
            startedAt,
            lastSeen: lastEventAt,
            isSelf: false,
            checkingIn: true,
            status: "ok",
            problems: [],
            health: {
              status: "healthy",
              startedAt,
              timestamp: lastEventAt,
              mode: "agent",
              schemaWait: "ready",
              ingestion: {
                running: true,
                parsedLines: 18_420,
                pendingRecords: 3,
                missingFiles: [],
                unavailableSources: [],
                formatRejectedSources: [],
                lastRecordAt: lastEventAt,
                status: "running",
                failedBatches: 0,
                failedRecords: 0,
                publishDropped: 0,
              },
              database: { reachable: true, servicesActive: true },
              geoip: {
                available: true,
                dbBuildDate: startedAt,
                asnAvailable: true,
                asnDbBuildDate: startedAt,
              },
              crowdsec: { enabled: false, lapiReachable: null },
              advisories: [],
            },
            payload: {
              processedRecords: 18_210,
              skippedLines: 14,
              ignoredLines: 196,
              sources: [
                {
                  kind: "file",
                  label: "/var/log/nginx/access.log",
                  serverName: "nostromo",
                  logFormat: "geometrikks-json",
                  available: true,
                  parsedLines: 18_420,
                  sizeBytes: 4_823_450,
                  modifiedAt: lastEventAt,
                  lastReadAt: lastEventAt,
                },
              ],
              errorSources: [
                {
                  path: "/var/log/nginx/error.log",
                  logFormat: "nginx",
                  serverName: "nostromo",
                  available: true,
                  linesRead: 37,
                  skippedLines: 1,
                  sizeBytes: 12_288,
                },
              ],
              errorIgnoredLines: 0,
              errorDroppedLines: 0,
            },
            serverLocations: [],
          },
        ],
      },
    }),
  )

  await page.goto("/settings/status")
  await expect(page.getByTestId("status-board")).toBeVisible()
  const ingestion = row(page, "ingestion")
  await expect(ingestion).toHaveAttribute("data-tone", "emerald")
  await expect(ingestion.getByText("Running", { exact: true })).toBeVisible()
  await expect(ingestion.getByText("via nostromo-agent", { exact: true })).toBeVisible()
  await expect(ingestion.getByText("18,420")).toBeVisible()
  await expect(ingestion.getByText("18,210")).toBeVisible()
  await expect(ingestion.getByText("access.log")).toBeVisible()
  await expect(ingestion.getByText("error.log")).toBeVisible()
  await expect(ingestion.getByText("12.0 KB")).toBeVisible()
  await expect(ingestion.getByRole("link", { name: "Open Agents" })).toHaveAttribute(
    "href",
    "/settings/agents?instance=nostromo-agent",
  )
})
