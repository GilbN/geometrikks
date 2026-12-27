const assert = require("node:assert/strict")
const test = require("node:test")
const fs = require("node:fs")
const path = require("node:path")
const ts = require("typescript")
const { smokeScope, selectTests, specAreas } = require("./smoke-scope.cjs")
const { collectTests } = require("./smoke-shards.cjs")

const pr = { event: "pull_request", branch: "develop", base: "base", head: "head" }
const scopeFor = (...paths) => smokeScope(pr, () => paths)

test("only PRs to develop with a known diff can skip tests", () => {
  const docs = () => ["site/content/page.mdx", "extension/popup.ts", "tests/test_logs.py"]
  assert.equal(smokeScope(pr, docs), "essential")
  assert.equal(smokeScope({ ...pr, event: "push" }, docs), "full")
  assert.equal(smokeScope({ ...pr, branch: "main" }, docs), "full")
  assert.equal(scopeFor(), "full")
  assert.equal(scopeFor("resources/lib/ip.test.ts"), "core")
})

test("one shared, sensitive or unknown path requires all tests", () => {
  for (const file of [
    "geometrikks/server/auth.py",
    "resources/components/dashboard/request-preview.tsx",
    "resources/components/map/SideDrawer.tsx",
    "resources/components/map/Unknown.tsx",
    "resources/components/analytics/time-chart.tsx",
    "tests/browser/login.ts",
    "tests/GeoLite2-City-Test.mmdb",
    ".github/workflows/ci.yml",
    "new-directory/guide.md",
  ]) {
    assert.equal(scopeFor("resources/routes/map.tsx", file), "full", file)
  }
})

const names = [
  "container-smoke",
  "decision-alerts",
  "map-pill",
  "page-scroll",
  "side-drag",
  "overview-card-charts",
  "chart-options",
  "command-palette",
  "inspector-dock",
  "new-spec",
]
const inventory = {
  suites: names.map((name) => ({
    specs: [{ file: name + ".pw.ts", id: name, title: "test", tests: [{ projectName: "smoke" }] }],
  })),
}
const manifest = {
  essentialSpecs: ["container-smoke.pw.ts"],
  protectedTests: ["decision-alerts.pw.ts › test"],
}
const durations = Object.fromEntries(collectTests(inventory).map(({ key }) => [key, 1]))
delete durations["inspector-dock.pw.ts › test"]

test("combine the core, changed specs and all affected pages, including links between pages", () => {
  const selected = (...paths) =>
    collectTests(selectTests(scopeFor(...paths), inventory, durations, manifest)).map(
      (t) => t.spec.id,
    )
  const core = ["container-smoke", "decision-alerts"]
  const unknown = ["inspector-dock", "new-spec"]
  assert.deepEqual(selected("resources/lib/ip.test.ts"), [...core, ...unknown])
  assert.deepEqual(
    selected(
      "resources/components/map/GeoMap.tsx",
      "tests/browser/page-scroll.pw.ts",
      "CHANGELOG.md",
    ),
    [...core, "map-pill", "page-scroll", "side-drag", "command-palette", ...unknown],
  )
  assert.deepEqual(
    selected("resources/components/analytics/flow/diagram.tsx", "resources/routes/index.tsx"),
    [
      ...core,
      "page-scroll",
      "overview-card-charts",
      "chart-options",
      "command-palette",
      ...unknown,
    ],
  )
  assert.deepEqual(selected("resources/routes/access-logs.tsx"), [
    ...core,
    "page-scroll",
    "command-palette",
    ...unknown,
  ])
})

test("a renamed or missing core test fails even a full run", () => {
  const missing = { ...manifest, protectedTests: ["old title"] }
  for (const scope of ["core", "full"]) {
    assert.throws(() => selectTests(scope, inventory, durations, missing), /Missing/)
  }
})

test("a page-specific change must cover every route that imports it", () => {
  const imports = new Map()
  const root = path.resolve(__dirname, "../..")
  const resources = path.join(root, "resources")
  const options = {
    paths: { "@/*": [resources + "/*"] },
    moduleResolution: ts.ModuleResolutionKind.Bundler,
  }
  const cache = ts.createModuleResolutionCache(root, (name) => name, options)
  const routes = fs.globSync("routes/**/*.tsx", { cwd: resources })
  for (const route of ["main.tsx", ...routes]) {
    const start = path.join(resources, route)
    const expected = scopeFor(path.relative(root, start))
    const pending = new Set([start])
    for (const file of pending) {
      const scope = scopeFor(path.relative(root, file))
      if (scope !== "full") assert.equal(scope, expected, file + " is also used by " + route)
      if (!imports.has(file)) {
        const source = ts.preProcessFile(fs.readFileSync(file, "utf8"), true, true)
        const deps = []
        for (const { fileName } of source.importedFiles) {
          if (!fileName.startsWith(".") && !fileName.startsWith("@/")) continue
          const { resolvedModule } = ts.resolveModuleName(fileName, file, options, ts.sys, cache)
          // The generated router links the app entry point to every page.
          if (resolvedModule && !resolvedModule.resolvedFileName.endsWith("/routeTree.gen.ts"))
            deps.push(resolvedModule.resolvedFileName)
        }
        imports.set(file, deps)
      }
      for (const dep of imports.get(file)) pending.add(dep)
    }
  }
})

test("mapped specs run for the pages they open directly", () => {
  for (const [name, areas] of Object.entries(specAreas)) {
    const source = fs.readFileSync(
      path.resolve(__dirname, "../../tests/browser/" + name + ".pw.ts"),
      "utf8",
    )
    for (const [, route] of source.matchAll(
      /\.goto\(\s*["'`]\/(map|access-logs|analytics|settings\/changelog)?(?=["'`?#/])/g,
    )) {
      const area = route === "settings/changelog" ? "changelog" : route || "dashboard"
      assert.ok(areas.includes(area), name + " also visits " + area)
    }
  }
})
