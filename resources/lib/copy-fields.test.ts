import { expect, it } from "vite-plus/test"
import { recordFields as access, tableFields } from "@/components/access-logs/copy-fields"
import { ACCESS_LOG_COLUMNS, combinedAccessLogColumns } from "@/components/access-logs/columns"
import { recordFields as debug } from "@/components/debug-logs/copy-fields"
import { recordFields as geo } from "@/components/geo-logs/copy-fields"
import {
  recordFields as lines,
  problemTableFields,
  problemRecordFields,
} from "@/components/error-logs/copy-fields"
import { PROBLEM_COLUMNS } from "@/components/error-logs/columns"
import type { ProblemSummary, ProblemDetail } from "@/generated/api/types.gen"
import type { AccessLog } from "@/lib/api"
import { formatRows, formatRecord, type CopyField } from "./copy-rows"

it("copies only visible fields in Combined order, including the country pair", () => {
  const columns = combinedAccessLogColumns(
    ACCESS_LOG_COLUMNS.filter((c) => ["method", "url", "country", "requestTime"].includes(c.key)),
  )
  const fields = tableFields(columns.flatMap((c) => c.fields))
  const row = {
    method: "GET",
    url: "/",
    host: "private",
    countryCode: "NO",
    countryName: "Norway",
    requestTime: 0.002,
  } as AccessLog
  expect(JSON.parse(formatRows(fields, [row], "JSON"))).toEqual([
    { method: "GET", url: "/", countryCode: "NO", countryName: "Norway", requestTime: 0.002 },
  ])
  expect(formatRows(fields, [row], "Markdown")).toBe(
    "| Method | URL | Country | Req time (s) |\n| --- | --- | --- | --- |\n| `GET` | `/` | Norway | 0.002 |",
  )
})

it("includes panel fields without linked or internal records", () => {
  const row = {
    id: 1,
    connection: 2,
    accessLogId: 3,
    stateCode: "NY",
    rawLine: "a|b",
    rawFields: {},
    locationId: 4,
    problemKey: "internal",
    matchedRequest: {},
  }
  function check<Row>(fields: readonly CopyField<Row>[], extras: Partial<Row>) {
    const output = JSON.parse(formatRecord(fields, { ...row, ...extras } as Row, "JSON"))

    expect(output).toMatchObject(extras)
    for (const key of ["locationId", "rawFields", "problemKey", "matchedRequest"])
      expect(output).not.toHaveProperty(key)
  }
  check(access, { id: 1, connection: 2 })
  check(geo, { stateCode: "NY" })
  check(debug, { id: 1, accessLogId: 3 })
  check(lines, { id: 1, rawLine: "a|b" })
})

it("limits Problem rows to the displayed hosts and first upstream", () => {
  const fields = problemTableFields(
    PROBLEM_COLUMNS.filter((c) => ["hosts", "upstream", "trend"].includes(c.key)),
  )
  const row = {
    topHosts: [{ value: "a.test", lines: 12 }],
    hostCount: 3,
    topUpstreams: [
      { value: "a", lines: 8 },
      { value: "b", lines: 4 },
    ],
    upstreamCount: 2,
  } as ProblemSummary
  expect(JSON.parse(formatRows(fields, [row], "JSON"))).toEqual([
    { hosts: ["a.test"], hostCount: 3, upstream: "a", upstreamCount: 2 },
  ])
  expect(formatRows(fields, [row], "Markdown")).toContain("| `a.test` +2 | `a` +1 |")
  expect(formatRows(fields, [row], "raw")).toBe("a.test +2\ta +1")
  const detail = {
    hosts: row.topHosts,
    topPaths: [{ value: "/login", lines: 12 }],
    buckets: ["hidden"],
  } as ProblemDetail
  expect(formatRecord(problemRecordFields, detail, "Markdown")).toContain(
    "| Top paths | `/login` (12) |",
  )
  const json = JSON.parse(formatRecord(problemRecordFields, detail, "JSON"))
  expect(json.hosts).toEqual(row.topHosts)
  expect(json).not.toHaveProperty("buckets")
})
