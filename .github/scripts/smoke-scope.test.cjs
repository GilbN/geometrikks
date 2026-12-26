const assert = require("node:assert/strict")
const test = require("node:test")
const { smokeScope } = require("./smoke-scope.cjs")

const pr = { event: "pull_request", branch: "develop", base: "base", head: "head" }
const docs = () => ["site/content/page.mdx"]

test("only PRs to develop with a known, unrelated diff use the short suite", () => {
  assert.equal(
    smokeScope(pr, () => [
      ...docs(),
      "extension/popup.ts",
      "tests/test_logs.py",
      "resources/lib/ip.test.ts",
    ]),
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
