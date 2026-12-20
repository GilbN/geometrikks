import { expect, it } from "vite-plus/test"
import { codeCell, formatRows, scalar } from "./copy-rows"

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
