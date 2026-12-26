import { expect, type Page } from "@playwright/test"

export const adminUser = process.env.SMOKE_ADMIN_USER ?? process.env.APP_ADMIN_USER ?? "admin"

export function adminMenu(page: Page) {
  return page
    .locator('[data-slot="sidebar"]')
    .first()
    .getByRole("button")
    .filter({ has: page.getByText(adminUser, { exact: true }) })
}

export function adminPassword() {
  const password = process.env.SMOKE_ADMIN_PASSWORD ?? process.env.APP_ADMIN_PASSWORD
  if (!password) throw new Error("Administrator credentials are required")
  return password
}

export async function login(page: Page) {
  const response = await page.request.post("/api/v1/auth/login", {
    data: { username: adminUser, password: adminPassword() },
  })
  expect(response.ok()).toBe(true)
}

export async function loginWithRange(page: Page) {
  await login(page)
  await page.addInitScript(() => {
    localStorage.setItem(
      "geometrikks-time-range",
      JSON.stringify({ range: "7d", pollInterval: 0, granularity: "auto" }),
    )
  })
}
