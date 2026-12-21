import { expect, test } from "@playwright/test"

test.use({ serviceWorkers: "block", viewport: { width: 1440, height: 900 } })

test("History copies visible fields in row order and keeps selections through a failed refresh", async ({
  page,
  context,
}) => {
  const password = process.env.SMOKE_ADMIN_PASSWORD ?? process.env.APP_ADMIN_PASSWORD
  const username = process.env.SMOKE_ADMIN_USER ?? process.env.APP_ADMIN_USER ?? "admin"
  expect(
    (await page.request.post("/api/v1/auth/login", { data: { username, password } })).ok(),
  ).toBe(true)
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  await page.addInitScript(() => {
    localStorage.setItem(
      "geometrikks-time-range",
      JSON.stringify({ range: "7d", pollInterval: 1500, granularity: "auto" }),
    )
    localStorage.setItem("mutedIpsVersion", "empty")
    localStorage.setItem(
      "geometrikks-columns-access-logs",
      JSON.stringify({ remoteUser: false, url: true, bytesSent: true }),
    )
  })
  let failing = false
  const items = Array.from({ length: 50 }, (_, index) => ({
    id: index + 1,
    timestamp: "2026-12-15T09:37:58Z",
    ipAddress: "192.0.2.10",
    method: "GET",
    url: "/path/" + index,
    host: "example.test",
    statusCode: 200,
    bytesSent: 12,
    remoteUser: "hidden-user",
  }))
  await page.route(
    (url) => url.pathname.replace(/\/$/, "") === "/api/v1/access-logs",
    (route) =>
      failing
        ? route.fulfill({ status: 500, json: { detail: "Refresh failed" } })
        : route.fulfill({ json: { items, total: 100, limit: 50, offset: 0 } }),
  )
  await page.goto("/access-logs")
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true }).filter({ visible: true })
  const row = (index: number) => page.locator(`tr[data-access-record="${index + 1}"]`)
  const checkbox = (index: number) => row(index).getByRole("checkbox")
  const header = page.getByRole("checkbox", { name: "Select all rows on this page" })
  const pager = page.locator("[data-pagination]")
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText())
  await button("Select").click()
  await checkbox(3).click()
  await row(1)
    .getByText("/path/1", { exact: true })
    .click({ modifiers: ["Shift"] })
  await expect(header).toHaveAttribute("aria-checked", "mixed")
  await expect(pager).toHaveCount(0)
  await button("Copy JSON").click()
  await expect.poll(clipboard).toContain('"/path/1"')
  expect(JSON.parse(await clipboard()).map((row: { url: string }) => row.url)).toEqual([
    "/path/1",
    "/path/2",
    "/path/3",
  ])
  expect(await clipboard()).not.toContain("remoteUser")
  await button("Copy Markdown").click()
  await expect.poll(clipboard).toContain("`/path/2`")
  expect((await clipboard()).split("\n")).toHaveLength(5)
  expect(await clipboard()).not.toContain("hidden-user")
  await button("Copy raw").click()
  await expect.poll(clipboard).toContain("\t/path/1\t")
  const lines = (await clipboard()).split(/\r?\n/)
  expect(lines.map((line) => line.split("\t").find((value) => value.startsWith("/path/")))).toEqual(
    ["/path/1", "/path/2", "/path/3"],
  )
  expect(await clipboard()).not.toContain("hidden-user")
  await button("Clear").click()
  await expect(header).toBeFocused()
  await expect(pager).toBeVisible()
  await checkbox(0).click()
  await checkbox(2).press("Shift+Space")
  await expect(checkbox(1)).toBeChecked()
  failing = true
  await button("Refresh data").click()
  await expect(page.getByText("Failed to load access logs.")).toBeVisible()
  await expect(button("Copy JSON")).toHaveCount(0)
  failing = false
  await expect(checkbox(1)).toBeChecked()
  await header.click()
  await expect(
    page
      .locator("footer")
      .getByText("50 selected", { exact: true })
      .filter({ visible: true })
      .last(),
  ).toBeVisible()
  await page.locator("thead").getByRole("button", { name: "Time", exact: true }).click()
  await expect(header).not.toBeChecked()
  await expect(pager).toBeVisible()
  await button("Done").click()
  await row(0).getByText("/path/0", { exact: true }).click()
  await expect(page.getByText("Request #1", { exact: true }).first()).toBeVisible()
})
