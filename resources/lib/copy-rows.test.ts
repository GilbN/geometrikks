import { expect, it } from "vite-plus/test"
import { codeCell, formatRows, scalar } from "./copy-rows"

it("copies raw rows without headers or extra columns from tabs in the log", () => {
  type Row = { path: string; bytes: number | null; flagged: boolean }
  const fields = [
    scalar<Row>("path", "Path"),
    scalar<Row>("bytes", "Bytes"),
    scalar<Row>("flagged", "Flagged"),
  ]
  const rows = [
    { path: "/a|b?c=`x`&d=1", bytes: 0, flagged: false },
    { path: "/b\tc\nd\u2028e", bytes: null, flagged: true },
  ]
  expect(formatRows(fields, rows, "raw")).toBe("/a|b?c=`x`&d=1\t0\tfalse\n/b c d e\t\ttrue")
})

it("keeps visitor text inside a single Markdown cell", () => {
  expect(codeCell("a|b\r\n@name")).toBe("`a\\|b  @name`")
  expect(codeCell("`a``b`")).toBe("``` `a``b` ```")
  expect(codeCell(" test ")).toBe("`  test  `")
  expect(codeCell("  ")).toBe("`  `")
  for (const n of [0, 1, 2, 3]) {
    const text = "a" + "\\".repeat(n) + "||https://example.test"
    expect(codeCell(text)).toBe("`a" + "\\".repeat(n + 1 + (n % 2)) + "|\\|https://example.test`")
  }
})

it("keeps missing values in JSON and leaves their cells empty", () => {
  type Row = { path?: string; bytes: number }
  const fields = [scalar<Row>("path", "Path"), scalar<Row>("bytes", "Bytes")]
  expect(formatRows(fields, [{ bytes: 0 }], "JSON")).toBe(
    '[\n  {\n    "path": null,\n    "bytes": 0\n  }\n]',
  )
  expect(formatRows(fields, [{ bytes: 0 }], "Markdown")).toBe(
    "| Path | Bytes |\n| --- | --- |\n|  | 0 |",
  )
})
