const { execFileSync } = require("node:child_process")
const fs = require("node:fs")
const { collectTests } = require("./smoke-shards.cjs")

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
  analytics: [
    /^(analytics-filter-bar|traffic-section|top-urls-table|top-ips-table)\.tsx$/,
    /^flow\/((controls|diagram|flow-skeleton|traffic-flow)\.tsx|(model|motion|waves)\.ts|diagram\.css)$/,
  ],
  map: [
    /^(GeoMap|MapControls|MapTopRow|MapFrameRate|LiveFeedList|LiveRail|LiveSummary|LiveVitalsPill)\.tsx$/,
  ],
  "access-logs": [
    /^(access-log-detail-sheet|access-log-quick-filters|access-logs-filter-bar|access-logs-table|live-tail|proxy-error-card)\.tsx$/,
  ],
}

function predictArea(paths) {
  if (!paths.length || paths.length > 8) return "full"
  const app = paths.filter((file) => !outsideApp(file))
  for (const [area, patterns] of Object.entries(pageFiles)) {
    const directory = `resources/components/${area}/`
    const matches = (file) =>
      file === `resources/routes/${area}.tsx` ||
      (file.startsWith(directory) &&
        patterns.some((pattern) => pattern.test(file.slice(directory.length))))
    if (app.every(matches)) return area
  }
  return "full"
}

function smokeScopes({ event, branch, base, head }, files = changedFiles) {
  const full = { scope: "full", prediction: "full" }
  if (event !== "pull_request" || branch !== "develop" || !base || !head) return full
  try {
    const paths = files(base, head)
    if (paths.length && paths.every(outsideApp)) {
      return { scope: "essential", prediction: "essential" }
    }
    return { scope: "full", prediction: predictArea(paths) }
  } catch {
    console.warn("Could not read the PR diff. Running all browser tests.")
    return full
  }
}

// Omit only known tests from these specs. An empty list means another page.
// Unlisted specs include cross-page flows, bans and reports.
const specAreas = {
  "analytics-host-filter": ["analytics", "access-logs"],
  "chart-options": ["analytics"],
  "error-logs": ["analytics", "access-logs"],
  "geo-logs-card-charts": [],
  "inspector-dock": ["access-logs"],
  "inspector-stepping": ["access-logs"],
  "install-notice": ["map"],
  "keyboard-shortcuts": ["access-logs"],
  "landscape-shell": ["map"],
  "log-timeline": ["access-logs"],
  "map-focus-back": ["map", "analytics"],
  "map-frame-rate": ["map"],
  "map-pill": ["map"],
  "map-range-chip": ["map"],
  "overview-card-charts": [],
  "page-numbers": ["access-logs"],
  "page-scroll": ["access-logs"],
  "page-scroll-map": ["map", "access-logs"],
  "phone-filter-rows": ["access-logs"],
  "phone-shell-map": ["map"],
  "record-links-map": ["map", "access-logs"],
  "satellite-map": ["map"],
  "settings-phone": [],
  "side-drag": [],
  "sidebar-state": [],
  "top-bar": ["analytics", "access-logs"],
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

function predict(area, list, durations, core) {
  const narrow = Object.hasOwn(pageFiles, area)
  if (!narrow && area !== "full") throw new Error("Missing browser scope")
  if (list.errors?.length) throw new Error("Playwright could not list all tests")
  const tests = collectTests(list).map(({ key, spec }) => {
    const areas = specAreas[spec.file.replace(/\.pw\.ts$/, "")]
    return {
      id: spec.id,
      key,
      core: core.has(key),
      selected:
        !narrow ||
        core.has(key) ||
        !Object.hasOwn(durations, key) ||
        !Array.isArray(areas) ||
        areas.includes(area),
    }
  })
  return { area, tests }
}

function compare({ area, tests }, report, status) {
  const expected = new Map(tests.map((test) => [test.id, test]))
  const rows = [{ name: "Core alone", field: "core", ms: 0 }]
  if (area !== "full") rows.push({ name: "Core and " + area, field: "selected", ms: 0 })
  const failures = []
  let incomplete = !area || !tests.length || expected.size !== tests.length || report.errors?.length
  for (const { key, spec } of collectTests(report)) {
    const planned = expected.get(spec.id)
    if (
      !spec.id ||
      planned?.key !== key ||
      rows.some(({ field }) => typeof planned[field] !== "boolean")
    ) {
      incomplete = true
      continue
    }
    expected.delete(spec.id)
    const smoke = spec.tests.filter((test) => test.projectName === "smoke")
    const results = smoke.flatMap((test) => test.results ?? [])
    if (smoke.length !== 1 || results.length !== 1) incomplete = true
    const failed = results.some((result) => ["failed", "timedOut"].includes(result.status))
    if (!failed && (results[0]?.status !== "passed" || !spec.ok)) incomplete = true
    for (const row of rows) {
      if (planned[row.field]) row.ms += results.length === 1 ? results[0].duration : NaN
      if (failed)
        failures.push(
          `- ${row.name} ${planned[row.field] ? "caught" : "**missed**"} failure in \`${key}\``,
        )
    }
  }
  incomplete ||= expected.size > 0 || (status !== "success" && !failures.length)
  if (incomplete) {
    failures.push("Inconclusive. Check the shard status and Playwright results.")
  }
  const summary = rows.map(({ name, field, ms }) => {
    const count = tests.filter((test) => test[field]).length
    const timing =
      !incomplete && Number.isFinite(ms)
        ? (ms / 1000).toFixed(1) + " s of test time"
        : "timing incomplete"
    return `- ${name} would run ${count}/${tests.length} tests in this shard (${timing}).`
  })
  return [...summary, ...failures].join("\n")
}

function main([command, ...args]) {
  const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"))
  if (command === "predict") {
    const [area, list, inventory] = args
    const core = coreKeys(read(inventory), read("tests/browser/smoke-core.json"))
    console.log(
      JSON.stringify(predict(area, read(list), read("tests/browser/smoke-durations.json"), core)),
    )
    return
  }
  if (command === "compare") {
    const prediction = read("smoke-artifacts/prediction.json")
    const results = read("smoke-artifacts/results.json")
    console.log(compare(prediction, results, process.env.SMOKE_JOB_STATUS))
    return
  }
  const { scope, prediction } = smokeScopes({
    event: process.env.GITHUB_EVENT_NAME,
    branch: process.env.GITHUB_BASE_REF,
    base: process.env.BASE_SHA,
    head: process.env.HEAD_SHA,
  })
  console.log("scope=" + scope)
  console.log("prediction=" + prediction)
  console.log("shards=" + (scope === "essential" ? "[1,2,3]" : "[1,2,3,4,5,6,7,8,9,10]"))
}

if (require.main === module) main(process.argv.slice(2))

module.exports = {
  smokeScopes,
  coreKeys,
  predict,
  compare,
}
