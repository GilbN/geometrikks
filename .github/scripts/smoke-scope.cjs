const { execFileSync } = require("node:child_process")
const fs = require("node:fs")
const { collectTests, testListLines } = require("./smoke-shards.cjs")

function outsideApp(file) {
  return (
    file === "AGENTS.md" ||
    /^(docs|site|extension|data\/screenshots)\//.test(file) ||
    /^tests\/(integration|extension|screenshots|seed)\//.test(file) ||
    /^tests\/[^/]+\.py$/.test(file)
  )
}

function changedFiles(base, head) {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" })
  // Compare the merge CI will test with its actual base. A rename out of
  // the app must still show up as a deletion on the app side.
  if (git("rev-parse", "HEAD^1", "HEAD^2").trim() !== base + "\n" + head) {
    console.warn("The checkout does not match the PR parents. Running all browser tests.")
    return []
  }
  return git("diff", "--no-renames", "--name-only", "-z", "HEAD^1", "HEAD")
    .split("\0")
    .filter(Boolean)
}

// Other pages use the chart helpers and map drawers in these directories.
const pageFiles = {
  dashboard: [
    /^(summary|summary-sections|error-traffic|traffic-panel|traffic-plot|threat-overlap|flagged-traffic|traffic-origins|availability)\.tsx$/,
  ],
  analytics: [
    /^(analytics-filter-bar|traffic-section|top-urls-table|top-ips-table)\.tsx$/,
    /^flow\/((controls|diagram|flow-skeleton|traffic-flow)\.tsx|(model|motion|waves)\.ts)$/,
  ],
  map: [
    /^(GeoMap|MapControls|MapTopRow|MapFrameRate|LiveFeedList|LiveRail|LiveSummary|LiveVitalsPill)\.tsx$/,
  ],
  "access-logs": [
    /^(access-log-detail-sheet|access-log-quick-filters|access-logs-filter-bar|access-logs-table|live-tail|proxy-error-card)\.tsx$/,
  ],
}

function smokeScope({ event, branch, base, head }, files = changedFiles) {
  if (event !== "pull_request" || branch !== "develop" || !base || !head) return "full"
  let paths
  try {
    paths = files(base, head)
  } catch {
    console.warn("Could not read the PR diff. Running all browser tests.")
    return "full"
  }
  if (!paths.length) return "full"
  if (paths.every(outsideApp)) return "essential"
  const scope = new Set(["core"])
  for (const file of paths) {
    if (outsideApp(file) || /^resources\/.+\.test\.tsx?$/.test(file)) continue
    if (file === "CHANGELOG.md") {
      scope.add("changelog")
      continue
    }
    const spec = /^tests\/browser\/([a-z0-9-]+\.pw\.ts)$/.exec(file)
    if (spec) {
      scope.add(spec[1])
      continue
    }
    const area = Object.keys(pageFiles).find((name) => {
      const folder = "resources/components/" + name + "/"
      const route = name === "dashboard" ? "index" : name
      return (
        file === "resources/routes/" + route + ".tsx" ||
        (file.startsWith(folder) &&
          pageFiles[name].some((pattern) => pattern.test(file.slice(folder.length))))
      )
    })
    if (!area) return "full"
    scope.add(area)
  }
  return [...scope].join(",")
}

// A spec can visit several pages. An empty array means none of the pages
// above. Keep unclassified specs until someone checks what they exercise.
const specAreas = {
  "abuseipdb-blacklist": ["access-logs"],
  "abuseipdb-report": ["access-logs", "dashboard"],
  "abuseipdb-reports-history": ["dashboard"],
  "analytics-host-filter": ["analytics", "access-logs", "dashboard"],
  "badge-hints": ["access-logs"],
  "banned-map": ["map"],
  "chart-options": ["analytics"],
  "command-palette": ["access-logs", "analytics", "dashboard", "map"],
  "decision-alerts": [],
  "decision-alerts-map": ["map"],
  "error-logs": ["analytics", "access-logs", "dashboard"],
  "geo-logs-card-charts": [],
  "geo-logs-drawer": [],
  "inspector-dock": ["access-logs"],
  "inspector-stepping": ["access-logs"],
  "install-notice": ["map", "dashboard"],
  "keyboard-shortcuts": ["access-logs", "dashboard"],
  "landscape-shell": ["map", "dashboard"],
  "log-timeline": ["access-logs"],
  "map-focus-back": ["map", "analytics"],
  "map-frame-rate": ["map"],
  "map-pill": ["map"],
  "map-range-chip": ["map"],
  "overview-card-charts": ["dashboard", "analytics"],
  "page-numbers": ["access-logs"],
  "page-scroll": ["access-logs", "dashboard"],
  "page-scroll-map": ["map", "access-logs"],
  "phone-back": ["access-logs", "dashboard"],
  "phone-back-map": ["map", "access-logs"],
  "phone-filter-rows": ["access-logs"],
  "phone-shell": ["dashboard", "analytics", "access-logs", "map"],
  "phone-shell-map": ["map"],
  "record-links": ["access-logs", "dashboard"],
  "record-links-map": ["map", "access-logs"],
  "satellite-map": ["map"],
  "security-alert-days": ["dashboard", "access-logs"],
  "settings-phone": ["changelog"],
  "side-drag": ["changelog"],
  "side-drawers": ["access-logs", "dashboard"],
  "sidebar-state": ["dashboard"],
  "top-bar": ["analytics", "access-logs", "dashboard"],
  "virtual-tables": ["access-logs"],
}

function coreKeys(list, { essentialSpecs, protectedTests }) {
  if (list.errors?.length) throw new Error("Playwright could not list all tests")
  const tests = collectTests(list)
  const files = new Set(tests.map(({ spec }) => spec.file))
  const keys = new Set(tests.map(({ key }) => key))
  if (keys.size !== tests.length || new Set(essentialSpecs).size !== essentialSpecs.length) {
    throw new Error("Duplicate test key or essential spec")
  }
  const core = new Set(
    tests.filter(({ spec }) => essentialSpecs.includes(spec.file)).map(({ key }) => key),
  )
  for (const file of essentialSpecs) {
    if (!files.has(file)) throw new Error(`Missing essential spec: ${file}`)
  }
  for (const key of protectedTests) {
    if (!keys.has(key) || core.has(key)) throw new Error(`Missing or repeated core test: ${key}`)
    core.add(key)
  }
  return core
}

function selectTests(scope, inventory, durations, manifest) {
  if (scope === "essential") return inventory // Playwright already selected these specs.
  const core = coreKeys(inventory, manifest)
  if (scope === "full") return inventory
  const [mode, ...include] = scope.split(",")
  if (mode !== "core") throw new Error("Unknown smoke scope: " + scope)
  const tests = collectTests(inventory)
  const selected = new Set()
  for (const { key, spec, listable } of tests) {
    // The last shard can only pick these up when we split the entire suite.
    if (!listable) return inventory
    const areas = specAreas[spec.file.replace(/\.pw\.ts$/, "")]
    if (
      core.has(key) ||
      include.includes(spec.file) ||
      !Object.hasOwn(durations, key) ||
      !Array.isArray(areas) ||
      areas.some((area) => include.includes(area))
    ) {
      selected.add(spec)
    }
  }
  const filterSuite = (suite) => ({
    ...suite,
    specs: suite.specs?.filter((spec) => selected.has(spec)),
    suites: suite.suites?.map(filterSuite),
  })
  const filtered = filterSuite(inventory)
  coreKeys(filtered, manifest)
  return filtered
}

if (require.main === module) {
  if (process.argv[2] === "select") {
    const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"))
    const inventory = read(process.argv[3])
    const selected = selectTests(
      process.env.CI_SMOKE_SCOPE,
      inventory,
      read("tests/browser/smoke-durations.json"),
      read("tests/browser/smoke-core.json"),
    )
    if (!process.argv[4]) {
      process.stdout.write(testListLines(collectTests(selected).map(({ key }) => key)))
      return
    }
    fs.writeFileSync(process.argv[4], JSON.stringify(selected))
    console.log(
      collectTests(selected).length + " of " + collectTests(inventory).length + " browser tests",
    )
  } else {
    const scope = smokeScope({
      event: process.env.GITHUB_EVENT_NAME,
      branch: process.env.GITHUB_BASE_REF,
      base: process.env.BASE_SHA,
      head: process.env.HEAD_SHA,
    })
    console.log("scope=" + scope)
    const count = scope === "essential" ? 3 : scope === "core" ? 7 : 10
    console.log("shards=" + JSON.stringify(Array.from({ length: count }, (_, i) => i + 1)))
  }
}

module.exports = { smokeScope, selectTests, specAreas }
