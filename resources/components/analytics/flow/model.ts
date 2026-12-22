import { isValidIp } from "@/lib/crowdsec"
import { arrayParam } from "@/lib/url-filters"
import type { TrafficFlowCell, TrafficFlowResponse } from "@/generated/api/types.gen"
import type { AnalyticsFilterState } from "@/lib/analytics-filters-context"
import {
  flowDimensions,
  flowClasses,
  encodeAnalyticsFilters,
  type Dimension,
  type FlowState,
} from "@/lib/analytics-search"
import { HTTP_CLASSES } from "@/lib/color-vision"
import { inclusiveWindow } from "@/lib/request-investigation"
import type { AccessLogsSearch } from "@/lib/access-logs-search"

export const layouts = [
  { name: "Countries", axes: ["country", "host", "status"], group: "host" },
  { name: "Networks", axes: ["asn", "host", "status"], group: "asn" },
  { name: "Servers", axes: ["country", "server", "host"], group: "server" },
] satisfies { name: string; axes: FlowState["axes"]; group: Dimension }[]
export const initialFlow: FlowState = { axes: layouts[0].axes, side: 0, pins: {} }
export type Pins = FlowState["pins"]
export type Key = TrafficFlowCell[Dimension]

export function changeAxis(axes: FlowState["axes"], index: number, dimension: Dimension) {
  const next: FlowState["axes"] = [...axes]
  const swap = axes.indexOf(dimension)
  if (swap >= 0) next[swap] = axes[index]
  next[index] = dimension
  return next
}

export function hostLabels(hosts: string[]) {
  const labels = new Map<string, string>()
  for (const host of hosts) {
    let name = host
    if (!host.includes(":") && !isValidIp(host)) {
      const parts = host.split(".")
      for (let count = 1; count < parts.length; count++) {
        const prefix = parts.slice(0, count).join(".")
        if (
          prefix &&
          !hosts.some((peer) => peer !== host && (peer === prefix || peer.startsWith(prefix + ".")))
        ) {
          name = prefix
          break
        }
      }
    }
    labels.set(host, name)
  }
  // On a narrow phone only the first letter and the last three may fit.
  // The numbered key shows the full names when those characters match.
  const key = hosts.filter((host) => {
    const name = labels.get(host)!
    return (
      name === "Other" ||
      hosts.some((peer) => {
        const other = labels.get(peer)!
        return (
          host !== peer &&
          Math.max(name.length, other.length) > 5 &&
          name[0] === other[0] &&
          name.slice(-3) === other.slice(-3)
        )
      })
    )
  })
  return { labels, key }
}

export function share(hits: number, total: number) {
  if (!hits || !total) return "0%"
  const percent = (hits * 100) / total
  return percent < 0.1 ? "<0.1%" : Number(percent.toFixed(1)) + "%"
}

export function sum(rows: TrafficFlowCell[]) {
  return rows.reduce((total, row) => total + row.hits, 0)
}

export function groups(rows: TrafficFlowCell[], dimension: Dimension) {
  const buckets = new Map<Key, TrafficFlowCell[]>()
  for (const row of rows) {
    const key = row[dimension]
    const bucket = buckets.get(key)
    if (bucket) bucket.push(row)
    else buckets.set(key, [row])
  }
  return Array.from(buckets, ([key, cells]) => ({ key, cells, hits: sum(cells) })).sort((a, b) =>
    dimension === "status"
      ? String(a.key).localeCompare(String(b.key))
      : a.key === null
        ? 1
        : b.key === null
          ? -1
          : b.hits - a.hits || String(a.key).localeCompare(String(b.key)),
  )
}

function matchesExcept(cell: TrafficFlowCell, pins: Pins, except: Dimension) {
  return flowDimensions.every(
    (axis) => axis === except || pins[axis] === undefined || cell[axis] === pins[axis],
  )
}

// Rank the entire interval so a selection never changes a group's color or order.
export function columnGroups(
  cells: TrafficFlowCell[],
  selected: ReadonlySet<TrafficFlowCell>,
  axis: Dimension,
  pins: Pins,
) {
  return groups(cells, axis).map(({ key, cells }) => {
    const matching = cells.filter((cell) => selected.has(cell))
    const hits = sum(matching)
    const count =
      pins[axis] !== undefined && pins[axis] !== key
        ? sum(cells.filter((cell) => matchesExcept(cell, pins, axis)))
        : hits
    return { key, cells, matching, hits, count }
  })
}

function visibleCells(interval: TrafficFlowCell[], { axes, hideOther }: FlowState) {
  if (!hideOther) return interval
  // Both phone tabs share all three columns. The response table always includes status.
  return interval.filter(
    (cell) => cell.status !== "other" && axes.every((axis) => cell[axis] !== null),
  )
}

export function summarize(interval: TrafficFlowCell[], state: FlowState) {
  const { axes, pins, hideOther } = state
  const classes = hideOther ? HTTP_CLASSES : flowClasses
  const cells = visibleCells(interval, state)
  const layout = layouts.find((option) => option.axes.every((axis, index) => axes[index] === axis))
  const group = layout?.group ?? axes.find((axis) => axis !== "status")!
  const all = cells.filter((cell) => matchesExcept(cell, pins, "status"))
  const rows = pins.status ? all.filter((cell) => cell.status === pins.status) : all
  const totals = classes.map((status) => ({
    status,
    hits: sum(all.filter((cell) => cell.status === status)),
  }))
  const target =
    pins.status ??
    totals.find((t) => t.status === "5xx" && t.hits)?.status ??
    totals.sort((a, b) => b.hits - a.hits)[0].status
  const breakdown = groups(all, group).map((row) => ({
    ...row,
    matching: sum(row.cells.filter((cell) => cell.status === target)),
    mix: classes.map((status) => ({
      status,
      hits: sum(row.cells.filter((cell) => cell.status === status)),
    })),
  }))
  const top = [...breakdown].sort((a, b) => b.matching - a.matching)[0]
  return {
    cells,
    layout,
    group,
    rows,
    total: sum(rows),
    baseline: sum(cells),
    target,
    breakdown,
    top,
    outOf: breakdown.reduce((count, row) => count + row.matching, 0),
  }
}

function narrow<T extends string | number>(
  pin: T | null | undefined,
  include: T[] | undefined,
  exclude: T[] | undefined,
  values: (T | null)[],
  topOnly: boolean,
) {
  if (pin === undefined && !topOnly) return [include, exclude]
  if (pin !== null && pin !== undefined) return [[pin], exclude]
  // Other is the complement of the whole window's named values, even after selecting a band.
  const names = new Set(values.filter((value): value is T => value !== null))
  if (pin === null && include?.length)
    return [include.filter((value) => !names.has(value)), exclude]
  // A change in rank alone must not remount the request preview.
  const sorted = Array.from(names).sort((a, b) => String(a).localeCompare(String(b)))
  if (topOnly) return [arrayParam(sorted) ?? include, exclude]
  return [undefined, arrayParam(Array.from(new Set([...(exclude ?? []), ...sorted])))]
}

export function logSearch(
  data: TrafficFlowResponse,
  filters: AnalyticsFilterState,
  state: FlowState,
) {
  const { axes, pins, hideOther } = state
  const cells = visibleCells(data.cells, state)
  const search: AccessLogsSearch = encodeAnalyticsFilters(filters)
  const topOnly = (axis: Dimension) => !!hideOther && axes.includes(axis)
  ;[search.host, search.hostx] = narrow(
    pins.host,
    search.host,
    search.hostx,
    cells.map((cell) => cell.host),
    topOnly("host"),
  )
  ;[search.country, search.countryx] = narrow(
    pins.country,
    search.country,
    search.countryx,
    cells.map((cell) => cell.country),
    topOnly("country"),
  )
  ;[search.asn, search.asnx] = narrow(
    pins.asn,
    search.asn,
    search.asnx,
    cells.map((cell) => cell.asn),
    topOnly("asn"),
  )
  ;[search.server, search.serverx] = narrow(
    pins.server,
    undefined,
    undefined,
    cells.map((cell) => cell.server),
    topOnly("server"),
  )
  if (pins.status === "other") search.statusx = [...HTTP_CLASSES]
  else if (pins.status) search.status = [pins.status]
  // Access Logs expands each class to 100 query parameters.
  else if (hideOther && data.cells.some((cell) => cell.status === "other")) {
    search.status = arrayParam(
      HTTP_CLASSES.filter((status) => cells.some((cell) => cell.status === status)),
    )
  }
  return {
    ...search,
    logWindow: inclusiveWindow({
      start: Date.parse(data.startDate),
      end: Date.parse(data.endDate),
    }),
  }
}
