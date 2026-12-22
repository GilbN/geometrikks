import { expect, test } from "@playwright/test"

// Windows and macOS stretch a page dragged past its edge. Linux needs the flag.
test.use({
  hasTouch: true,
  launchOptions: { args: ["--enable-features=ElasticOverscroll"] },
  serviceWorkers: "block",
  viewport: { width: 1280, height: 800 },
})

test("a sideways drag keeps the page behind the sidebar", async ({ page }) => {
  const password = process.env.SMOKE_ADMIN_PASSWORD ?? process.env.APP_ADMIN_PASSWORD
  if (!password) throw new Error("Administrator credentials are required")
  const username = process.env.SMOKE_ADMIN_USER ?? process.env.APP_ADMIN_USER ?? "admin"
  expect(
    (await page.request.post("/api/v1/auth/login", { data: { username, password } })).ok(),
  ).toBe(true)
  await page.goto("/settings/changelog")
  const title = page.getByRole("heading", { level: 1, name: "Changelog" })
  await expect(title).toBeVisible()
  await page.evaluate(() => document.fonts.ready)

  // The stretch moves no layout box and no scroll offset, so only pixels show it.
  const heading = (await title.boundingBox())!
  const sidebar = (await page.locator('[data-slot="sidebar-container"]').boundingBox())!
  const titleClip = { x: heading.x, y: 0, width: heading.width, height: 56 }
  const logoClip = { x: sidebar.width - 80, y: 0, width: 80, height: 56 }
  const titleBefore = await page.screenshot({ clip: titleClip })
  const logoBefore = await page.screenshot({ clip: logoClip })

  const client = await page.context().newCDPSession(page)
  const touchAt = (x: number) => [{ x, y: 28 }]
  await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: touchAt(700) })
  for (let x = 680; x >= 300; x -= 20)
    await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: touchAt(x) })
  const titleDuring = await page.screenshot({ clip: titleClip })
  const logoDuring = await page.screenshot({ clip: logoClip })
  await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })

  expect(titleDuring.equals(titleBefore), "the page stretches").toBe(false)
  expect(logoDuring.equals(logoBefore), "the sidebar stays on top").toBe(true)
})
