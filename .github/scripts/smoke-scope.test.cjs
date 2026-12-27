const assert = require("node:assert/strict")
const test = require("node:test")
const { smokeScopes, coreKeys, predict, compare } = require("./smoke-scope.cjs")

const pr = { event: "pull_request", branch: "develop", base: "base", head: "head" }
const docs = () => ["site/content/page.mdx"]

test("only PRs to develop with a known, unrelated diff use the short suite", () => {
  assert.equal(
    smokeScopes(pr, () => [...docs(), "extension/popup.ts", "tests/test_logs.py"]).scope,
    "essential",
  )
  assert.equal(smokeScopes({ ...pr, event: "push" }, docs).scope, "full")
  assert.equal(smokeScopes({ ...pr, branch: "main" }, docs).scope, "full")
  assert.equal(smokeScopes(pr, () => []).scope, "full")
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
    assert.equal(smokeScopes(pr, () => [...docs(), file]).scope, "full", file)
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
        tests: [{ projectName: "smoke", results: [{ status: "passed", duration: 1200 }] }],
      },
    ],
  })),
})

test("the trial keeps security checks, new specs and links between pages", () => {
  const common = [
    "container-smoke",
    "security-alert-days",
    "banned-map",
    "abuseipdb-report",
    "command-palette",
    "new",
    "settings-phone",
    "page-scroll",
  ]
  const list = report(...common, "analytics-host-filter", "record-links-map", "map-focus-back")
  const core = coreKeys(list, {
    essentialSpecs: ["container-smoke.pw.ts"],
    protectedTests: ["settings-phone.pw.ts › test"],
  })
  const durations = Object.fromEntries(
    list.suites.map(({ specs }) => [specs[0].file + " › test", 1]),
  )
  delete durations["page-scroll.pw.ts › test"]
  const keep = (area) =>
    predict(area, list, durations, core)
      .tests.filter((test) => test.selected)
      .map((test) => test.id)
  assert.deepEqual(keep("analytics"), [...common, "analytics-host-filter", "map-focus-back"])
  assert.deepEqual(keep("map"), [...common, "record-links-map", "map-focus-back"])
  assert.deepEqual(keep("access-logs"), [...common, "analytics-host-filter", "record-links-map"])
  assert.equal(keep("full").length, list.suites.length)
})

const sample = () => report("map-pill", "chart-options")
const timings = { "map-pill.pw.ts › test": 3.2, "chart-options.pw.ts › test": 2 }
const prediction = predict("map", sample(), timings, new Set())

test("the baseline includes whole essential files and rejects missing or repeated tests", () => {
  const core = {
    essentialSpecs: ["map-pill.pw.ts"],
    protectedTests: ["chart-options.pw.ts › test"],
  }
  const keys = coreKeys(sample(), core)
  assert.deepEqual([...keys], Object.keys(timings))
  assert.throws(() => coreKeys(report("map-pill"), core), /Missing/)
  assert.throws(() => coreKeys(report("chart-options"), core), /Missing/)
  assert.throws(
    () => coreKeys(sample(), { ...core, protectedTests: Object.keys(timings) }),
    /repeated/,
  )
  const baseline = predict("full", sample(), timings, keys)
  const summary = compare(baseline, sample(), "success")
  assert.match(summary, /Core alone.*2\/2.*2.4 s/)
  assert.doesNotMatch(summary, /Core and/)
})

test("compare reports included failures and failures that the trial would miss", () => {
  assert.match(compare(prediction, sample(), "success"), /Core and map.*1\/2.*1.2 s of test time/)
  const failed = sample()
  failed.suites[0].specs[0].tests[0].results[0].status = "failed"
  failed.suites[1].specs[0].tests[0].results[0].status = "timedOut"
  const summary = compare(prediction, failed, "failure")
  assert.match(summary, /Core alone.*missed.*map-pill/)
  assert.match(summary, /Core and map caught failure.*map-pill/)
  assert.match(summary, /missed.*failure.*chart-options/)
  failed.suites.shift()
  assert.match(compare(prediction, failed, "failure"), /missed.*chart-options.*\nInconclusive/)
})

test("incomplete or inconsistent results cannot confirm a prediction", () => {
  for (const results of [
    report(),
    report("map-pill"),
    report("map-pill", "map-pill"),
    report("map-pill", "unknown"),
    { ...sample(), errors: [{}] },
  ])
    assert.match(compare(prediction, results, "success"), /timing incomplete[\s\S]*Inconclusive/)
  for (const statuses of [[], ["skipped"], ["interrupted"], ["failed", "passed"]]) {
    const results = sample()
    results.suites[1].specs[0].tests[0].results = statuses.map((status) => ({ status }))
    assert.match(compare(prediction, results, "failure"), /Inconclusive/)
  }
  assert.match(compare(prediction, sample(), "failure"), /Inconclusive/)
})
