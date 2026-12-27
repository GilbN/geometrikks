const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const test = require("node:test")

const shards = require("./smoke-shards.cjs")

const spec = (title, file, results) => ({
  title,
  id: title,
  file,
  tests: [{ projectName: "smoke", results }],
})

const report = {
  suites: [
    {
      title: "map.pw.ts",
      file: "map.pw.ts",
      specs: [spec("pans", "map.pw.ts", [{ status: "passed", duration: 4000 }])],
      suites: [
        {
          title: "landscape phone",
          file: "map.pw.ts",
          specs: [spec("keeps the panel", "map.pw.ts", [{ status: "passed", duration: 12340 }])],
        },
      ],
    },
    {
      title: "themes.pw.ts",
      file: "themes.pw.ts",
      specs: [
        {
          title: "only in another project",
          file: "themes.pw.ts",
          tests: [{ projectName: "themes", results: [{ duration: 1000 }] }],
        },
      ],
    },
  ],
}

test("collectTests keys smoke tests by file and title path", () => {
  assert.deepEqual(
    shards.collectTests(report).map((entry) => entry.key),
    ["map.pw.ts › pans", "map.pw.ts › landscape phone › keeps the panel"],
  )
})

test("timings use the median across runs and ignore other projects", () => {
  const second = structuredClone(report)
  second.suites[0].specs[0].tests[0].results[0].duration = 6000
  const third = structuredClone(report)
  third.suites[0].specs[0].tests[0].results[0].duration = 60000
  third.suites[0].suites = []
  second.suites[0].suites[0].specs[0].tests[0].results[0].duration = 10000
  assert.deepEqual(shards.durationsFromReports([report, second, third]), {
    "map.pw.ts › landscape phone › keeps the panel": 11.2,
    "map.pw.ts › pans": 6,
  })
})

test("planShards assigns every test once and balances by duration", () => {
  const durations = { a: 100, b: 60, c: 50, d: 40, e: 10 }
  const plan = shards.planShards(Object.keys(durations), durations, 2)

  assert.deepEqual(plan.flat().sort(), ["a", "b", "c", "d", "e"])
  const loads = plan.map((keys) => keys.reduce((sum, key) => sum + durations[key], 0))
  assert.ok(Math.abs(loads[0] - loads[1]) <= 30, `unbalanced: ${loads}`)
})

test("planShards weighs an unrecorded test at the median and starts shard 1 behind", () => {
  const plan = shards.planShards(["slow", "new", "quick"], { slow: 50, quick: 10 }, 2)

  // The cache writer takes 30s for "new" and 10s for "quick".
  assert.deepEqual(plan, [["new", "quick"], ["slow"]])
})

test("the last shard runs whatever the other lists do not claim", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-shards-"))
  shards.writePlan([["a › one"], ["b › two"], ["c › three"]], dir, true)

  assert.equal(
    fs.readFileSync(path.join(dir, "2.args"), "utf8"),
    `--test-list=${path.join(dir, "2.txt")}`,
  )
  assert.equal(fs.readFileSync(path.join(dir, "2.txt"), "utf8"), "[smoke] › b › two\n")
  assert.equal(
    fs.readFileSync(path.join(dir, "3.args"), "utf8"),
    `--test-list-invert=${path.join(dir, "3.txt")}`,
  )
  assert.equal(
    fs.readFileSync(path.join(dir, "3.txt"), "utf8"),
    "[smoke] › a › one\n[smoke] › b › two\n",
  )
})

test("the last shard of a reduced run only takes its own tests", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-shards-"))
  t.after(() => fs.rmSync(dir, { recursive: true }))
  shards.writePlan([["a › one"], ["b › two"]], dir)
  const list = path.join(dir, "2.txt")
  assert.equal(fs.readFileSync(path.join(dir, "2.args"), "utf8"), "--test-list=" + list)
  assert.equal(fs.readFileSync(list, "utf8"), "[smoke] › b › two\n")
})

const listed = (...specs) => ({
  suites: [
    {
      title: "a.pw.ts",
      file: "a.pw.ts",
      specs: specs.map(([id, title]) => ({ ...spec(title, "a.pw.ts", []), id })),
    },
  ],
})

test("each smoke test must pass exactly once across all shards", () => {
  const all = listed(["1", "one"], ["2", "two"])
  const reports = [listed(["1", "one"]), listed(["2", "two"])]
  for (const report of reports) {
    report.suites[0].specs[0].tests[0].results = [{ status: "passed", duration: 1000 }]
  }
  shards.verifyResults(all, reports)
  assert.throws(() => shards.verifyResults(all, [...reports, listed()]), /Empty/)
  const second = reports[1].suites[0].specs[0].tests[0]
  second.results[0].status = "skipped"
  assert.throws(() => shards.verifyResults(all, reports), /two/)
})

test("unevenTests reports tests that run twice or not at all", () => {
  const all = listed(["1", "one"], ["2", "two"], ["3", "three"])
  const uneven = shards.unevenTests(all, [listed(["1", "one"], ["2", "two"]), listed(["2", "two"])])

  assert.deepEqual(uneven, ["a.pw.ts › two runs on 2 shards", "a.pw.ts › three runs on 0 shards"])
})

// Mirrors Playwright's loadTestList. A line selects a test in the same file
// whose titles start with the line's trimmed parts.
function playwrightSelects(line, test) {
  const [, file, ...titles] = line.split("›").map((part) => part.trim())
  return file === test.file && titles.every((title, index) => test.titles[index] === title)
}

test("every test runs on exactly one shard, even with overlapping and unlistable titles", () => {
  const tests = [
    { file: "a.pw.ts", titles: ["opens"] },
    { file: "a.pw.ts", titles: ["opens", "nested"] },
    { file: "a.pw.ts", titles: ["opens", "nested", "deeper"] },
    { file: "a.pw.ts", titles: ["a › b"] },
    { file: "a.pw.ts", titles: ["a", "b"] },
    { file: "a.pw.ts", titles: [" padded"] },
    { file: "a.pw.ts", titles: ["padded"] },
    { file: "a.pw.ts", titles: ["two"] },
    { file: "a.pw.ts", titles: ["two\nlines"] },
    ...Array.from({ length: 12 }, (_, index) => ({ file: "b.pw.ts", titles: [`test ${index}`] })),
  ]
  const report = {
    suites: [...new Set(tests.map((entry) => entry.file))].map((file) => ({
      title: file,
      file,
      specs: [],
      suites: [],
    })),
  }
  for (const entry of tests) {
    let suite = report.suites.find((fileSuite) => fileSuite.file === entry.file)
    for (const describe of entry.titles.slice(0, -1)) {
      let child = suite.suites.find((candidate) => candidate.title === describe)
      if (!child) {
        child = { title: describe, file: entry.file, specs: [], suites: [] }
        suite.suites.push(child)
      }
      suite = child
    }
    suite.specs.push(spec(entry.titles.at(-1), entry.file, []))
  }
  const collected = shards.collectTests(report)
  const unlistable = new Set(collected.filter((entry) => !entry.listable).map((entry) => entry.key))
  const total = 6
  const plan = shards.planShards(
    collected.map((entry) => entry.key),
    {},
    total,
    unlistable,
  )
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-shards-"))
  shards.writePlan(plan, dir, unlistable.size > 0)
  const lines = plan.map((_, index) => {
    const out = path.join(dir, `${index + 1}.txt`)
    // Read like loadTestList: one entry per line, trimmed, no blanks or comments.
    return fs
      .readFileSync(out, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"))
  })

  for (const entry of tests) {
    const runs = lines.filter((shardLines, index) =>
      index < total - 1
        ? shardLines.some((line) => playwrightSelects(line, entry))
        : !shardLines.some((line) => playwrightSelects(line, entry)),
    ).length
    assert.equal(runs, 1, `${entry.file} › ${entry.titles.join(" › ")} runs on ${runs} shards`)
  }
})
