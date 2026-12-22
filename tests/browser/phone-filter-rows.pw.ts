import { expect, test, type Page } from "@playwright/test"

test.use({ serviceWorkers: "block", viewport: { width: 393, height: 852 } })

async function login(page: Page) {
  const password = process.env.SMOKE_ADMIN_PASSWORD ?? process.env.APP_ADMIN_PASSWORD
  if (!password) throw new Error("Administrator credentials are required")
  const username = process.env.SMOKE_ADMIN_USER ?? process.env.APP_ADMIN_USER ?? "admin"
  expect(
    (await page.request.post("/api/v1/auth/login", { data: { username, password } })).ok(),
  ).toBe(true)
}

async function openFilters(page: Page, search = "") {
  await login(page)
  await page.route("**/api/v1/access-logs/facets*", (route) =>
    route.fulfill({
      json: {
        hosts: ["cloud.example.com", "git.example.com"],
        servers: ["edge-1"],
        logFormats: ["traefik-json"],
        countries: [{ code: "NO", name: "Norway" }],
        cities: ["Oslo"],
        asns: [
          { asn: 15169, organization: "Google LLC" },
          { asn: 13335, organization: "Cloudflare, Inc." },
        ],
      },
    }),
  )
  await page.goto(`/access-logs${search}`)
  await page.getByRole("button", { name: /^Filters/ }).click()
  const drawer = page.locator('[data-slot="drawer-content"]')
  await expect(drawer.getByRole("heading", { name: "Filters" })).toBeVisible()
  return drawer
}

test.describe("touch screen", () => {
  test.use({ hasTouch: true, isMobile: true })

  test("the drawer combines Listed with a linked status without dropping the host", async ({
    page,
  }) => {
    const drawer = await openFilters(page, "?statusClass=5&host=%5B%22git.example.com%22%5D")
    const group = drawer.getByRole("radiogroup", { name: "HTTP status" })
    await expect(group.getByRole("radio", { name: "5xx" })).toBeChecked()
    await drawer.getByRole("button", { name: "Listed", exact: true }).tap()
    await group.getByRole("radio", { name: "4xx" }).tap()
    await expect(page).toHaveURL(/statusClass=4/)
    const search = new URL(page.url()).searchParams
    expect(search.get("listed")).toBe("true")
    expect(search.get("host")).toBe('["git.example.com"]')
    await drawer.getByRole("button", { name: "Clear filters" }).tap()
    await expect(group.getByRole("radio", { name: "All" })).toBeChecked()
    await expect(page).not.toHaveURL(/listed=/)
  })

  test("device emulation gets the search page, since its multi-select is still an inline list box", async ({
    page,
  }) => {
    const drawer = await openFilters(page)
    await expect(drawer.getByRole("listbox")).toHaveCount(0)
    await drawer.getByRole("button", { name: /^Host: Any/ }).click()
    await expect(drawer.getByRole("heading", { name: "Host" })).toBeVisible()
    await expect(page).not.toHaveURL(/host=/)
  })

  test.describe("a phone's browser, which draws a multi-select as one line", () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript(() =>
        Object.defineProperty(HTMLSelectElement.prototype, "offsetHeight", { get: () => 44 }),
      )
    })

    test("the native Status list lets a code and its class replace each other", async ({
      page,
    }) => {
      const drawer = await openFilters(page, "?statusClass=5")
      const status = drawer.getByRole("listbox", { name: "Status", exact: true })
      await expect(status).toHaveValues(["5xx"])
      await status.selectOption(["5xx", "502"])
      await expect(status).toHaveValues(["502"])
      await status.selectOption(["502", "5xx"])
      await expect(status).toHaveValues(["5xx"])
      const excluded = drawer.getByRole("listbox", { name: "Exclude Status" })
      await excluded.selectOption("503")
      await expect(excluded).toHaveValues(["503"])
      await expect(status).toHaveValues(["5xx"])
      await expect(page).toHaveURL(/statusClass=5/)
    })

    test("a short list is a native multi-select and the row shows the picks", async ({ page }) => {
      const drawer = await openFilters(page)
      const methods = drawer.getByRole("listbox", { name: "Method", exact: true })
      await expect(methods).toBeEnabled()
      await methods.selectOption(["GET", "POST"])

      await expect(
        page
          .locator("label")
          .filter({ has: page.getByRole("listbox", { name: "Method", exact: true }) }),
      ).toContainText("GET +1")
      await expect(page).toHaveURL(/method=/)
    })

    for (const exclude of [false, true]) {
      test(`${exclude ? "Exclude Host" : "Host"} can remove a selection missing from the host options`, async ({
        page,
      }) => {
        const name = exclude ? "Exclude Host" : "Host"
        const parameter = exclude ? "hostx" : "host"
        const value = "staging.example.com"
        const query = new URLSearchParams({ [parameter]: JSON.stringify([value]) })
        const drawer = await openFilters(page, `?${query}`)
        await drawer.getByRole("button", { name: `${name}: ${value}`, exact: true }).click()
        await drawer.getByRole("textbox", { name: "Search host", exact: true }).fill("staging")
        const host = drawer.getByRole("button", { name: value, exact: true })
        await expect(host).toHaveAttribute("aria-pressed", "true")
        await host.click()
        await expect.poll(() => new URL(page.url()).searchParams.has(parameter)).toBe(false)
      })

      test(`${exclude ? "Exclude Host" : "Host"} opens a searchable list instead of the native picker`, async ({
        page,
      }) => {
        const drawer = await openFilters(page)
        const name = exclude ? "Exclude Host" : "Host"
        const parameter = exclude ? "hostx" : "host"
        await expect(drawer.getByRole("listbox", { name, exact: true })).toHaveCount(0)
        await drawer
          .getByRole("button", { name: `${name}: ${exclude ? "None" : "Any"}`, exact: true })
          .click()
        await expect(drawer.getByRole("heading", { name, exact: true })).toBeVisible()
        const search = drawer.getByRole("textbox", { name: "Search host", exact: true })
        await search.fill("git")
        await expect(
          drawer.getByRole("button", { name: "cloud.example.com", exact: true }),
        ).toHaveCount(0)
        const host = drawer.getByRole("button", { name: "git.example.com", exact: true })
        await host.click()
        await expect(host).toHaveAttribute("aria-pressed", "true")
        await expect
          .poll(() => JSON.parse(new URL(page.url()).searchParams.get(parameter) ?? "[]"))
          .toEqual(["git.example.com"])

        await drawer.getByRole("button", { name: "Filters", exact: true }).click()
        const row = drawer.getByRole("button", { name: `${name}: git.example.com`, exact: true })
        await expect(row).toBeVisible()
        await row.click()
        await drawer.getByRole("button", { name: "git.example.com", exact: true }).click()
        await expect.poll(() => new URL(page.url()).searchParams.has(parameter)).toBe(false)
      })
    }

    test("picking an excluded host under Show only moves it across", async ({ page }) => {
      const query = new URLSearchParams({ hostx: JSON.stringify(["git.example.com"]) })
      const drawer = await openFilters(page, `?${query}`)
      await drawer.getByRole("button", { name: "Host: Any", exact: true }).click()
      await drawer.getByRole("textbox", { name: "Search host", exact: true }).fill("git")
      await drawer.getByRole("button", { name: "git.example.com", exact: true }).click()
      await expect
        .poll(() => JSON.parse(new URL(page.url()).searchParams.get("host") ?? "[]"))
        .toEqual(["git.example.com"])
      expect(new URL(page.url()).searchParams.has("hostx")).toBe(false)
    })

    test("picking an excluded method under Show only moves it across", async ({ page }) => {
      const query = new URLSearchParams({ methodx: JSON.stringify(["GET"]) })
      const drawer = await openFilters(page, `?${query}`)
      await drawer.getByRole("listbox", { name: "Method", exact: true }).selectOption(["GET"])
      await expect
        .poll(() => JSON.parse(new URL(page.url()).searchParams.get("method") ?? "[]"))
        .toEqual(["GET"])
      expect(new URL(page.url()).searchParams.has("methodx")).toBe(false)
    })

    test("excludes a server picked from the native list", async ({ page }) => {
      const drawer = await openFilters(page)
      const excluded = drawer.getByRole("listbox", { name: "Exclude Server" })
      await expect(excluded).toBeEnabled()
      await excluded.selectOption("edge-1")

      await expect(
        page
          .locator("label")
          .filter({ has: page.getByRole("listbox", { name: "Exclude Server", exact: true }) }),
      ).toContainText("edge-1")
      await expect(page).toHaveURL(/serverx=/)
    })
  })

  test("a long list opens a search page and going back returns to the row", async ({ page }) => {
    const drawer = await openFilters(page)
    const row = drawer.getByRole("button", { name: /^ASN: Any/ })
    await row.click()

    await expect(drawer.getByRole("heading", { name: "ASN" })).toBeVisible()
    await expect(row).toBeHidden()
    const back = drawer.getByRole("button", { name: "Filters" })
    await expect(back).toBeFocused()
    await drawer.getByPlaceholder("Search ASN").fill("google")
    await drawer.getByRole("button", { name: /Google LLC/ }).click()

    await back.click()
    const picked = drawer.getByRole("button", { name: /^ASN: AS15169/ })
    await expect(picked).toBeVisible()
    await expect(picked).toBeFocused()
  })

  test("changing a filter leaves the page where iOS scrolled it for the keyboard", async ({
    page,
  }) => {
    const drawer = await openFilters(page)
    // On a slow CI runner the drawer is still sliding in here, and a scroll
    // set during the slide moves (300 came back as 172).
    await drawer.evaluate((element) =>
      Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)),
    )
    await page.evaluate(() => {
      document.documentElement.style.height = "2000px"
      window.scrollTo(0, 300)
    })
    expect(await page.evaluate(() => window.scrollY)).toBe(300)

    const field = drawer.getByRole("textbox", { name: "Exclude IP" })
    await field.fill("198.51.100.9")
    await field.press("Enter")
    await expect(page).toHaveURL(/198\.51\.100\.9/)
    await page.waitForTimeout(300)

    expect(await page.evaluate(() => window.scrollY)).toBe(300)
  })

  test("an excluded IP is typed, listed and removable", async ({ page }) => {
    const drawer = await openFilters(page)
    const field = drawer.getByRole("textbox", { name: "Exclude IP" })
    await field.fill("198.51.100.9")
    await field.press("Enter")

    const remove = drawer.getByRole("button", { name: "Remove exclusion 198.51.100.9" })
    await expect(remove).toBeVisible()
    await remove.click()
    await expect(remove).toHaveCount(0)
  })
})

test("Debug logs' Lines is a native single-choice row", async ({ page }) => {
  await login(page)
  const requests: URL[] = []
  await page.route(
    (url) => url.pathname.replace(/\/$/, "") === "/api/v1/access-log-debug",
    (route) => {
      requests.push(new URL(route.request().url()))
      return route.fulfill({ json: { items: [], total: 0, limit: 25, offset: 0 } })
    },
  )
  await page.goto("/debug-logs")
  await page.getByRole("button", { name: /^Filters/ }).click()
  const drawer = page.locator('[data-slot="drawer-content"]')
  const lines = drawer.getByRole("combobox", { name: "Lines", exact: true })
  await lines.selectOption("malformed")
  await expect(
    page
      .locator("label")
      .filter({ has: page.getByRole("combobox", { name: "Lines", exact: true }) }),
  ).toContainText("Malformed only")
  await expect.poll(() => requests.at(-1)?.searchParams.get("malformed")).toBe("true")
})

test("a mouse gets the search page, since a multi-select would be an inline list box", async ({
  page,
}) => {
  const drawer = await openFilters(page)
  await expect(drawer.getByRole("listbox")).toHaveCount(0)
  await drawer.getByRole("button", { name: /^Host: / }).click()
  await expect(drawer.getByRole("heading", { name: "Host" })).toBeVisible()
})
