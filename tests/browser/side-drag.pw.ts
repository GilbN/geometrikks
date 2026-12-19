import { expect, test } from "@playwright/test"

// Windows and macOS stretch a page dragged past its edge. Linux needs the flag.
test.use({
  hasTouch: true,
  launchOptions: { args: ["--enable-features=ElasticOverscroll"] },
  serviceWorkers: "block",
  viewport: { width: 1280, height: 800 },
})

test("a sideways drag leaves the page beside the sidebar", async ({ page }) => {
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
  const box = (await title.boundingBox())!
  const clip = { x: box.x - 20, y: box.y, width: box.width + 40, height: box.height }
  const before = await page.screenshot({ clip })

  const client = await page.context().newCDPSession(page)
  const touchAt = (x: number) => [{ x, y: box.y + box.height / 2 }]
  await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: touchAt(700) })
  for (let x = 680; x >= 300; x -= 20)
    await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: touchAt(x) })
  const during = await page.screenshot({ clip })
  await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })

  expect(during.equals(before)).toBe(true)
})
