import { mkdtempSync, readdirSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test } from "vite-plus/test"
import { burst } from "./burst"

test("a burst order appears whole, under its final name only", () => {
  const dir = mkdtempSync(join(tmpdir(), "burst-"))
  burst(dir, "203.0.113.9", 30, 3)
  expect(readdirSync(dir)).toEqual(["203.0.113.9.json"])
  expect(JSON.parse(readFileSync(join(dir, "203.0.113.9.json"), "utf8"))).toEqual({
    count: 30,
    rate: 3,
  })
})
