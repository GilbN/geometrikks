const { execFileSync } = require("node:child_process")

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

function smokeScope({ event, branch, base, head }, files = changedFiles) {
  if (event !== "pull_request" || branch !== "develop" || !base || !head) return "full"
  try {
    const paths = files(base, head)
    return paths.length && paths.every(outsideApp) ? "essential" : "full"
  } catch {
    console.warn("Could not read the PR diff. Running all browser tests.")
    return "full"
  }
}

if (require.main === module) {
  const scope = smokeScope({
    event: process.env.GITHUB_EVENT_NAME,
    branch: process.env.GITHUB_BASE_REF,
    base: process.env.BASE_SHA,
    head: process.env.HEAD_SHA,
  })
  console.log("scope=" + scope)
  console.log("shards=" + (scope === "essential" ? "[1,2,3]" : "[1,2,3,4,5,6,7,8,9,10]"))
}

module.exports = { smokeScope }
