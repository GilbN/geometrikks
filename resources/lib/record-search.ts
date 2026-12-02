/**
 * The record a log page shows lives in the URL: `record` names the row and
 * `at` says when it happened. Access log lines and stored raw lines are keyed
 * by id and time, because their tables are stored by time and the time keeps a
 * lookup to one chunk. A Geo Logs row is a location and IP over a range, so
 * `at` there is an ISO 8601 interval. An alert needs only its id.
 *
 * An alert behind a decision is looked up by `decision` and `decisionIp` until
 * the answer names the alert. Then `record` holds the alert and `decision`
 * stays as the row to mark.
 *
 * An id is written as a number: the router quotes a string that reads as one.
 */
import { z } from "zod"

export const recordSearchShape = {
  record: z.union([z.number(), z.string()]).optional().catch(undefined),
  at: z.string().optional().catch(undefined),
  decision: z.union([z.number(), z.string()]).optional().catch(undefined),
  decisionIp: z.string().min(1).optional().catch(undefined),
}

export interface RecordSearch {
  record?: number | string
  at?: string
  decision?: number | string
  decisionIp?: string
}

export const NO_RECORD = {
  record: undefined,
  at: undefined,
  decision: undefined,
  decisionIp: undefined,
} satisfies RecordSearch

const POSITIVE_INT = /^[1-9]\d*$/

function positiveId(value: number | string | undefined): number | null {
  if (value === undefined || !POSITIVE_INT.test(String(value))) return null
  return Number.isSafeInteger(Number(value)) ? Number(value) : null
}

function validTime(value: string | undefined): value is string {
  return value !== undefined && !Number.isNaN(Date.parse(value))
}

/** An access log line or a stored raw line. */
export function lineRecord(line: { id: number; at: string }): RecordSearch {
  return { record: line.id, at: line.at }
}

export function parseLineRecord(search: RecordSearch): { id: number; at: string } | null {
  const id = positiveId(search.record)
  return id !== null && validTime(search.at) ? { id, at: search.at } : null
}

export interface GeoRecordKey {
  locationId: number
  ip: string
  from: string
  to: string
}

export function geoRecord(key: GeoRecordKey): RecordSearch {
  return { record: `${key.locationId}@${key.ip}`, at: `${key.from}/${key.to}` }
}

export function parseGeoRecord(search: RecordSearch): GeoRecordKey | null {
  if (typeof search.record !== "string") return null
  const split = search.record.indexOf("@")
  if (split < 1) return null
  const locationId = search.record.slice(0, split)
  const ip = search.record.slice(split + 1)
  const [from, to, ...rest] = search.at?.split("/") ?? []
  const id = positiveId(locationId)
  if (id === null || !ip || rest.length > 0) return null
  if (!validTime(from) || !validTime(to)) return null
  return { locationId: id, ip, from, to }
}

export function alertRecord(id: number): RecordSearch {
  return { record: id, at: undefined }
}

export function parseAlertRecord(search: RecordSearch): number | null {
  return positiveId(search.record)
}

export interface DecisionLookup {
  decisionId: number
  ip: string
}

export type DecisionAlertState =
  | { kind: "lookup"; decisionId: number; ip: string }
  | { kind: "alert"; alertId: number; decisionId: number | null }
  | null

export function decisionLookupRecord(lookup: DecisionLookup): RecordSearch {
  return { ...NO_RECORD, decision: lookup.decisionId, decisionIp: lookup.ip }
}

export function parseDecisionAlert(search: RecordSearch): DecisionAlertState {
  const alertId = positiveId(search.record)
  const decisionId = positiveId(search.decision)
  if (alertId !== null) return { kind: "alert", alertId, decisionId }
  if (decisionId === null || !search.decisionIp) return null
  return { kind: "lookup", decisionId, ip: search.decisionIp }
}

/** The URL that shows a looked-up alert by id, or null when the URL no
 *  longer holds that lookup: the answer came after a close or another pick. */
export function foundSearch(
  latest: RecordSearch,
  lookup: DecisionLookup,
  alertId: number,
): RecordSearch | null {
  const holds =
    positiveId(latest.record) === null &&
    positiveId(latest.decision) === lookup.decisionId &&
    latest.decisionIp === lookup.ip
  return holds ? { ...NO_RECORD, record: alertId, decision: lookup.decisionId } : null
}

interface CountWindow {
  from: string
  to: string
}

/** Range picks that run from a fixed start up to now, so they grow. */
const GROWING_RANGES = new Set(["today", "this_week", "this_month"])
/** Range picks tied to the calendar, which move to new days rather than roll. */
const CALENDAR_RANGES = new Set([...GROWING_RANGES, "yesterday", "last_week", "last_month"])

/** A row counted over another range than the record's is not its row.
 *
 *  A record opened here keeps its row while the range pick stays the same. A
 *  rolling pick may move past the record's window as polls go on. A calendar
 *  pick that moved to another day must still overlap it.
 *
 *  A record from a link needs the windows to overlap. A custom range must
 *  match exactly, a rolling range keeps its length, and Today keeps its start. */
export function geoRowCountedForRecord(
  record: CountWindow,
  counted: CountWindow,
  opened: (CountWindow & { rangeKey: string }) | null,
  rangeKey: string,
  custom: boolean,
): boolean {
  const [aFrom, aTo, bFrom, bTo] = [record.from, record.to, counted.from, counted.to].map((time) =>
    Date.parse(time),
  )
  const overlap = aFrom < bTo && bFrom < aTo
  if (opened && opened.from === record.from && opened.to === record.to) {
    const rolling = !custom && !CALENDAR_RANGES.has(rangeKey)
    return opened.rangeKey === rangeKey && (rolling || overlap)
  }
  if (!overlap) return false
  if (custom) return aFrom === bFrom && aTo === bTo
  if (Math.abs(aTo - aFrom - (bTo - bFrom)) < 1000) return true
  return GROWING_RANGES.has(rangeKey) && Math.abs(aFrom - bFrom) < 1000
}
