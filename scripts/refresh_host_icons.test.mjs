import test from "node:test"
import assert from "node:assert/strict"
import { aliasesFor, artworkInfo, keepNames, themePairs } from "./refresh_host_icons.mjs"

await test("theme pairs use visible pixels, keep distinct originals and skip mismatched artwork", () => {
  const artwork = new Map()
  function add(id, gray, width = 1) {
    const pixels = Buffer.from([gray, gray, gray, 255, 255 - gray, 255 - gray, 255 - gray, 0])
    artwork.set(id, artworkInfo(id, Buffer.from([gray, width]), pixels, { width, height: 1 }))
  }
  add("one", 0)
  add("one-dark", 255)
  add("two", 128)
  add("two-dark", 0)
  add("two-light", 255)
  add("three", 0)
  add("three-dark", 255)
  add("three-light", 0)
  add("wordmark-light", 0)
  add("wordmark-dark", 255)
  add("alone-dark", 0)
  add("different", 0)
  add("different-light", 255, 4)
  add("close", 125)
  add("close-dark", 130)
  add("one-dark-light", 0)
  add("same-dark", 0)
  add("same-light", 0)
  add("mixed", 0)
  add("mixed-dark", 255, 4)
  add("mixed-light", 255)
  assert.deepEqual(
    { ...themePairs(artwork) },
    {
      one: ["one", "one-dark"],
      "two-dark": ["two-dark", "two-light", "two-adaptive"],
      three: ["three-light", "three-dark"],
      "wordmark-dark": ["wordmark-light", "wordmark-dark", "wordmark"],
      mixed: ["mixed", "mixed-light"],
    },
  )
})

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
