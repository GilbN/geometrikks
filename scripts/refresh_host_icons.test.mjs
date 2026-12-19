import test from "node:test"
import assert from "node:assert/strict"
import { aliasesFor, keepNames } from "./refresh_host_icons.mjs"

await test("unlisted artwork is selectable and a missing variant stays out", () => {
  const entries = aliasesFor(["base", "actual", "unlisted"], {
    base: { aliases: ["reader"], colors: { light: "actual", dark: "absent" } },
  })
  assert.deepEqual([...entries.keys()], ["base", "actual", "unlisted"])
  assert.deepEqual([...entries.get("actual")], ["base", "reader"])
})
await test("unique artwork carries names through a rename without treating search terms as redirects", () => {
  const old = new Map([
    ["old", ["old brand"]],
    ["other", ["another"]],
  ])
  const aliases = new Map([
    ["new", new Set()],
    ["different", new Set(["other"])],
  ])
  keepNames(aliases, old, { new: "123", different: "456" }, { old: "123", other: "789" })
  assert.deepEqual([...aliases.get("new")], ["old", "old brand"])
  assert.deepEqual([...aliases.get("different")], ["other"])
})
await test("matching multiple products leaves their names alone", () => {
  const aliases = new Map([
    ["first", new Set()],
    ["second", new Set()],
  ])
  keepNames(aliases, new Map([["old", []]]), { first: "a", second: "a" }, { old: "a" })
  assert([...aliases.values()].every((terms) => !terms.size))
})
