const assert = require("node:assert/strict")
const test = require("node:test")
const { smokeScope, smokeScopes, predict, compare } = require("./smoke-scope.cjs")

const pr = { event: "pull_request", branch: "develop", base: "base", head: "head" }
const docs = () => ["site/content/page.mdx"]

test("only PRs to develop with a known, unrelated diff use the short suite", () => {
  assert.equal(
    smokeScope(pr, () => [...docs(), "extension/popup.ts", "tests/test_logs.py"]),
    "essential",
  )
  assert.equal(smokeScope({ ...pr, event: "push" }, docs), "full")
  assert.equal(smokeScope({ ...pr, branch: "main" }, docs), "full")
  assert.equal(
    smokeScope(pr, () => []),
    "full",
  )
})

test("one application, browser, fixture or unknown path requires all tests", () => {
  for (const file of [
    "geometrikks/server/auth.py",
    "resources/routes/map.tsx",
    "resources/lib/ip.test.ts",
    "tests/browser/login.ts",
    "tests/GeoLite2-City-Test.mmdb",
    "CHANGELOG.md",
    ".github/workflows/ci.yml",
    "new-directory/guide.md",
  ]) {
    assert.equal(
      smokeScope(pr, () => [...docs(), file]),
      "full",
      file,
    )
  }
})

test("the trial narrows a single page while CI still runs the full suite", () => {
  for (const [prediction, file] of [
    ["analytics", "resources/components/analytics/flow/diagram.tsx"],
    ["map", "resources/components/map/GeoMap.tsx"],
    ["access-logs", "resources/components/access-logs/live-tail.tsx"],
  ]) {
    const paths = () => [...docs(), file, `resources/routes/${prediction}.tsx`]
    assert.deepEqual(smokeScopes(pr, paths), { scope: "full", prediction })
    assert.equal(smokeScopes({ ...pr, event: "push" }, paths).prediction, "full")
    assert.equal(smokeScopes({ ...pr, branch: "main" }, paths).prediction, "full")
  }
  assert.deepEqual(smokeScopes(pr, docs), { scope: "essential", prediction: "essential" })
})

test("shared code, unknown files and ambiguous changes keep the full prediction", () => {
  const map = "resources/routes/map.tsx"
  for (const paths of [
    [],
    [map, "resources/routes/analytics.tsx"],
    [map, "resources/components/map/SideDrawer.tsx"],
    [map, "resources/components/map/Unknown.tsx"],
    ["resources/components/analytics/time-chart.tsx"],
    [map, "geometrikks/server/auth.py"],
    [map, "vite.config.ts"],
    [map, ".github/workflows/ci.yml"],
    [map, "tests/browser/map-pill.pw.ts"],
    [map, ...Array(8).fill("resources/components/map/GeoMap.tsx")],
  ]) {
    assert.deepEqual(
      smokeScopes(pr, () => paths),
      { scope: "full", prediction: "full" },
    )
  }
})

const report = (...names) => ({
  errors: [],
  suites: names.map((id) => ({
    specs: [
      {
        file: id + ".pw.ts",
        title: "test",
        id,
        ok: true,
        tests: [{ projectName: "smoke", results: [{ status: "passed" }] }],
      },
    ],
  })),
})

test("the trial keeps security checks, new specs and links between pages", () => {
  const common = ["container-smoke", "security-alert-days", "banned-map", "abuseipdb-report", "new"]
  const list = report(
    ...common,
    "analytics-host-filter",
    "record-links-map",
    "map-focus-back",
    "settings-phone",
  )
  const keep = (area) =>
    predict(area, list, {})
      .tests.filter((test) => test.selected)
      .map((test) => test.id)
  assert.deepEqual(keep("analytics"), [...common, "analytics-host-filter", "map-focus-back"])
  assert.deepEqual(keep("map"), [...common, "record-links-map", "map-focus-back"])
  assert.deepEqual(keep("access-logs"), [...common, "analytics-host-filter", "record-links-map"])
  assert.equal(keep("full").length, list.suites.length)
})

const sample = () => report("map-pill", "chart-options")
const prediction = predict("map", sample(), { "map-pill.pw.ts › test": 3.2 })

test("compare reports included failures and failures that the trial would miss", () => {
  assert.match(compare(prediction, sample(), "success"), /1\/2.*3.2 s recorded.*\nAll tests passed/)
  const failed = sample()
  failed.suites[0].specs[0].tests[0].results[0].status = "failed"
  failed.suites[1].specs[0].tests[0].results[0].status = "timedOut"
  const summary = compare(prediction, failed, "failure")
  assert.match(summary, /Caught failure.*map-pill/)
  assert.match(summary, /Missed.*failure.*chart-options/)
  failed.suites.shift()
  assert.match(compare(prediction, failed, "failure"), /Missed.*chart-options.*\nInconclusive/)
})

test("incomplete or inconsistent results cannot confirm a prediction", () => {
  for (const results of [
    report(),
    report("map-pill"),
    report("map-pill", "map-pill"),
    report("map-pill", "unknown"),
    { ...sample(), errors: [{}] },
  ])
    assert.match(compare(prediction, results, "success"), /Inconclusive/)
  for (const statuses of [[], ["skipped"], ["interrupted"], ["failed", "passed"]]) {
    const results = sample()
    results.suites[1].specs[0].tests[0].results = statuses.map((status) => ({ status }))
    assert.match(compare(prediction, results, "failure"), /Inconclusive/)
  }
  assert.match(compare(prediction, sample(), "failure"), /Inconclusive/)
})
