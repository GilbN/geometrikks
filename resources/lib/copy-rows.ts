export type CopyFormat = "JSON" | "Markdown" | "raw"

type CellText = (value: unknown, trusted?: boolean) => string

export interface CopyField<Row> {
  label: string
  json: (row: Row) => Record<string, unknown>
  cell: (row: Row, text: CellText) => string
}

function clean(text: string) {
  return text.replace(/\p{Cc}|\u2028|\u2029/gu, " ")
}

export function codeCell(value: string | null | undefined): string {
  if (!value) return ""
  // An even backslash count before a pipe can end a GitHub table cell mid-span.
  const text = clean(value).replace(/\\+\|?|\|/g, (run) => {
    if (!run.endsWith("|")) return run
    return "\\".repeat(run.length + (run.length % 2 === 0 ? 1 : 0)) + "|"
  })
  const longest = text.match(/`+/g)?.reduce((length, run) => Math.max(length, run.length), 0) ?? 0
  const fence = "`".repeat(longest + 1)
  const pad =
    text.startsWith("`") ||
    text.endsWith("`") ||
    (text.startsWith(" ") && text.endsWith(" ") && text.trim())
      ? " "
      : ""
  return fence + pad + text + pad + fence
}

function rawText(value: unknown) {
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  return typeof value === "string" ? clean(value) : ""
}

function markdownText(value: unknown, trusted = false) {
  if (typeof value === "string" && !trusted) return codeCell(value)
  return rawText(value).replace(/[\\`*_{}[\]()<>#|~!@&]/g, "\\$&")
}

export function scalar<Row>(
  key: keyof Row & string,
  label: string,
  trusted = false,
): CopyField<Row> {
  return {
    label,
    json: (row) => ({ [key]: row[key] ?? null }),
    cell: (row, text) => text(row[key], trusted),
  }
}

export function country<Row extends { countryCode: string | null; countryName: string | null }>(
  label: string,
): CopyField<Row> {
  return {
    label,
    json: (row) => ({ countryCode: row.countryCode ?? null, countryName: row.countryName ?? null }),
    cell: (row, text) => text(row.countryName || row.countryCode, true),
  }
}

function project<Row>(fields: readonly CopyField<Row>[], row: Row) {
  return Object.assign({}, ...fields.map((field) => field.json(row)))
}

function table(headers: string[], lines: string[][]) {
  return [headers, headers.map(() => "---"), ...lines]
    .map((cells) => "| " + cells.join(" | ") + " |")
    .join("\n")
}

export function formatRows<Row>(
  fields: readonly CopyField<Row>[],
  rows: readonly Row[],
  format: CopyFormat,
) {
  if (format === "JSON")
    return JSON.stringify(
      rows.map((row) => project(fields, row)),
      null,
      2,
    )
  if (format === "raw")
    return rows.map((row) => fields.map((field) => field.cell(row, rawText)).join("\t")).join("\n")
  return table(
    fields.map((field) => field.label),
    rows.map((row) => fields.map((field) => field.cell(row, markdownText))),
  )
}

export function formatRecord<Row>(
  fields: readonly CopyField<Row>[],
  row: Row,
  format: Exclude<CopyFormat, "raw">,
) {
  if (format === "JSON") return JSON.stringify(project(fields, row), null, 2)
  return table(
    ["Field", "Value"],
    fields.map((field) => [field.label, field.cell(row, markdownText)]),
  )
}
