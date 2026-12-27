/** Each page supplies the filters its rows support. The menu does not need
 *  to know how the page stores those filters. */
import type { AccessLogFilterState } from "@/lib/access-log-filters-context"
import type { GeoLogEntry } from "@/generated/api/types.gen"
import type { AccessLog, ErrorLogLine } from "@/lib/api"
import type { AnalyticsFilterState } from "@/lib/analytics-filters-context"
import { countryDisplayName } from "@/lib/country-flags"
import type { ErrorLogFilterState } from "@/lib/error-log-filters-context"
import type { GeoLogFilterState } from "@/lib/geo-log-filters-context"
import { statusSelection, type StatusValue } from "@/lib/status-filters"

export interface FilterTarget {
  more?: {
    title: string
    section?: string
    clear: () => void
    aggregate: boolean
  }
  /** What the value is, as the menu names it: "IP", "host", "country". */
  noun: string
  /** The value as the menu shows it: an IP, a host, "AS13335". */
  value: string
  /** Whether the value already sits in the include or exclude list. */
  state: "include" | "exclude" | null
  /** Read the current lists after the original row leaves the table. */
  stateFor?: (filters: object) => FilterTarget["state"]
  /** Absent when the page has no include filter for this value. */
  include?: () => void
  /** Absent when the page has no exclude filter for this value. */
  exclude?: () => void
  remove: () => void
}

/** What a row hands the menu. The header shows the location and network;
 *  each page picks the values it can filter on. */
export interface IpRowValues {
  ip: string
  statusCode?: number
  method?: string | null
  logFormat?: string | null
  host?: string | null
  server?: string | null
  servers?: readonly string[]
  countryCode?: string | null
  countryName?: string | null
  city?: string | null
  asn?: number | null
  asOrganization?: string | null
}

type ListTarget<F> = FilterTarget & { withoutValue: (current: F) => F }

type ListKey<F, V> = { [K in keyof F]: F[K] extends V[] ? K : never }[keyof F]

function listOf<F, V>(filters: F, key: ListKey<F, V> | null): V[] {
  return key === null ? [] : (filters[key] as unknown as V[])
}

function withList<F, V>(filters: F, key: ListKey<F, V> | null, values: V[]): F {
  return key === null ? filters : { ...filters, [key]: values }
}

/**
 * A target backed by a page's include and exclude lists. Adding a value to
 * one list takes it out of the other, so a value is never in both.
 */
export function listFilterTarget<F, V extends string | number = string>({
  noun,
  value,
  label = String(value),
  filters,
  setFilters,
  includeKey,
  excludeKey,
}: {
  noun: string
  value: V
  /** How the menu shows the value; defaults to the value itself. */
  label?: string
  filters: F
  setFilters: (updater: (prev: F) => F) => void
  includeKey: ListKey<F, V> | null
  excludeKey: ListKey<F, V> | null
}): ListTarget<F> {
  const without = (list: V[]) => list.filter((entry) => entry !== value)
  const update = (include: (list: V[]) => V[], exclude: (list: V[]) => V[]) =>
    setFilters((prev) =>
      withList(
        withList(prev, includeKey, include(listOf(prev, includeKey))),
        excludeKey,
        exclude(listOf(prev, excludeKey)),
      ),
    )
  const withoutValue = (current: F) =>
    withList(
      withList(current, includeKey, without(listOf(current, includeKey))),
      excludeKey,
      without(listOf(current, excludeKey)),
    )
  const stateFor = (current: F): FilterTarget["state"] =>
    listOf(current, includeKey).includes(value)
      ? "include"
      : listOf(current, excludeKey).includes(value)
        ? "exclude"
        : null
  return {
    noun,
    value: label,
    state: stateFor(filters),
    stateFor: (current) => stateFor(current as F),
    include:
      includeKey === null ? undefined : () => update((list) => [...without(list), value], without),
    exclude:
      excludeKey === null ? undefined : () => update(without, (list) => [...without(list), value]),
    withoutValue,
    remove: () => setFilters(withoutValue),
  }
}

/** A target backed by a single-value include filter, like Debug Logs' IP box. */
export function singleFilterTarget({
  noun,
  value,
  current,
  setValue,
}: {
  noun: string
  value: string
  current: string | undefined
  setValue: (next: string | undefined) => void
}): FilterTarget {
  return {
    noun,
    value,
    state: current === value ? "include" : null,
    include: () => setValue(value),
    remove: () => setValue(undefined),
  }
}

type SetFilters<F> = (updater: (prev: F) => F) => void

/** "Belgium" for a row with BE; the code itself when the name is unknown. */
export function countryLabel(code: string, name?: string | null): string {
  return name ?? countryDisplayName(code) ?? code
}

function countryTarget<F>(
  { countryCode, countryName }: Pick<IpRowValues, "countryCode" | "countryName">,
  filters: F,
  setFilters: SetFilters<F>,
  includeKey: ListKey<F, string>,
  excludeKey: ListKey<F, string> | null = null,
): ListTarget<F>[] {
  if (!countryCode) return []
  return [
    listFilterTarget<F>({
      noun: "country",
      value: countryCode,
      label: countryLabel(countryCode, countryName),
      filters,
      setFilters,
      includeKey,
      excludeKey,
    }),
  ]
}

/** The include and exclude ASN lists in a page's filter state. */
interface AsnFilterLists {
  asns: number[]
  asnsExclude: number[]
}

/** A target for one ASN, for a row that is a network rather than an IP. */
export function asnFilterTarget<F extends AsnFilterLists>(
  asn: number,
  filters: F,
  setFilters: SetFilters<F>,
): ListTarget<F> {
  return listFilterTarget<F, number>({
    noun: "ASN",
    value: asn,
    label: `AS${asn}`,
    filters,
    setFilters,
    includeKey: "asns" as ListKey<F, number>,
    excludeKey: "asnsExclude" as ListKey<F, number>,
  })
}

/** A target for one host, for a row keyed by host rather than by IP. */
export function hostFilterTarget<F extends { hosts: string[]; hostsExclude: string[] }>(
  host: string,
  filters: F,
  setFilters: SetFilters<F>,
): FilterTarget {
  return listFilterTarget<F>({
    noun: "host",
    value: host,
    filters,
    setFilters,
    includeKey: "hosts" as ListKey<F, string>,
    excludeKey: "hostsExclude" as ListKey<F, string>,
  })
}

function asnTarget<F extends AsnFilterLists>(
  { asn }: Pick<IpRowValues, "asn">,
  filters: F,
  setFilters: SetFilters<F>,
): ListTarget<F>[] {
  return asn == null ? [] : [asnFilterTarget(asn, filters, setFilters)]
}

type TextFilterKey<F> = {
  [K in ListKey<F, string> & string]: `${K}Exclude` extends ListKey<F, string> ? K : never
}[ListKey<F, string> & string]

function logRowTargets<F>(filters: F, setFilters: SetFilters<F>, title: string) {
  const targets: ListTarget<F>[] = []
  let direct: FilterTarget | undefined
  const add = (
    noun: string,
    value: string | null | undefined,
    key: TextFilterKey<F>,
    { label }: { label?: string } = {},
  ) => {
    if (!value?.trim()) return
    const target = listFilterTarget<F>({
      noun,
      value,
      label,
      filters,
      setFilters,
      includeKey: key,
      excludeKey: `${key}Exclude` as ListKey<F, string>,
    })
    if (key === "ips") direct = target
    else targets.push(target)
  }
  const sectionStarts = new Map<number, string>()
  const startSection = (name: string) => sectionStarts.set(targets.length, name)
  const grouped = (aggregate = false) => {
    const clear = () =>
      setFilters((prev) => targets.reduce((current, target) => target.withoutValue(current), prev))
    let section: string | undefined
    const more = targets.map((target, index) => {
      section = sectionStarts.get(index) ?? section
      return { ...target, more: { title, section, clear, aggregate } }
    })
    return direct ? [direct, ...more] : more
  }
  return { targets, add, grouped, startSection }
}

export function accessLogIpValues(row: AccessLog): IpRowValues {
  return {
    ip: row.ipAddress,
    statusCode: row.statusCode,
    method: row.method,
    logFormat: row.logFormat,
    host: row.host,
    server: row.server,
    countryCode: row.countryCode,
    countryName: row.countryName,
    city: row.city,
    asn: row.autonomousSystemNumber,
    asOrganization: row.autonomousSystemOrganization,
  }
}

export function accessLogFilterTargets(
  filters: AccessLogFilterState,
  setFilters: SetFilters<AccessLogFilterState>,
) {
  return (row: IpRowValues): FilterTarget[] => {
    const { targets, add, grouped, startSection } = logRowTargets(
      filters,
      setFilters,
      "Request filters",
    )
    add("IP", row.ip, "ips")
    add("host", row.host, "hosts")
    add("server", row.server, "servers")
    add("method", row.method, "methods")
    if (row.statusCode != null) {
      targets.push(
        listFilterTarget<AccessLogFilterState, StatusValue>({
          noun: "status",
          value: row.statusCode,
          filters,
          includeKey: "statusCodes",
          excludeKey: "statusCodesExclude",
          setFilters: (update) =>
            setFilters((prev) => {
              const next = update(prev)
              return {
                ...prev,
                ...statusSelection(prev, next.statusCodes, next.statusCodesExclude),
              }
            }),
        }),
      )
    }
    add("source format", row.logFormat, "logFormats")
    startSection("Client")
    targets.push(...countryTarget(row, filters, setFilters, "countryCodes", "countryCodesExclude"))
    add("city", row.city, "cities")
    targets.push(...asnTarget(row, filters, setFilters))
    return grouped()
  }
}

export function geoLogIpValues(row: GeoLogEntry): IpRowValues {
  return {
    ip: row.ipAddress,
    countryCode: row.countryCode,
    countryName: row.countryName,
    city: row.city,
    asn: row.asn,
    asOrganization: row.asOrganization,
    servers: row.servers,
  }
}

export function geoLogFilterTargets(
  filters: GeoLogFilterState,
  setFilters: SetFilters<GeoLogFilterState>,
) {
  return (row: IpRowValues): FilterTarget[] => {
    const { targets, add, grouped } = logRowTargets(
      filters,
      setFilters,
      row.servers ? "Event filters" : "Client filters",
    )
    add("IP", row.ip, "ips")
    targets.push(...countryTarget(row, filters, setFilters, "countryCodes", "countryCodesExclude"))
    add("city", row.city, "cities")
    for (const server of new Set(row.servers)) add("server", server, "servers")
    targets.push(...asnTarget(row, filters, setFilters))
    return grouped(row.servers === undefined)
  }
}

export function analyticsFilterTargets(
  filters: AnalyticsFilterState,
  setFilters: SetFilters<AnalyticsFilterState>,
) {
  return (row: IpRowValues): FilterTarget[] => {
    const { targets, add, grouped } = logRowTargets(filters, setFilters, "Client filters")
    add("IP", row.ip, "ips")
    targets.push(...countryTarget(row, filters, setFilters, "countryCodes", "countryCodesExclude"))
    add("city", row.city, "cities")
    targets.push(...asnTarget(row, filters, setFilters))
    return grouped(true)
  }
}

export function errorLogFilterTargets(
  filters: ErrorLogFilterState,
  setFilters: SetFilters<ErrorLogFilterState>,
) {
  return (
    line: Partial<ErrorLogLine>,
    signature?: string,
    upstreamLabel?: string,
  ): FilterTarget[] => {
    const { targets, add, grouped, startSection } = logRowTargets(
      filters,
      setFilters,
      "Error filters",
    )
    add("IP", line.clientIp, "ips")
    add("level", line.level, "levels")
    add("problem", line.problemKey, "problems", { label: signature?.trim() || "This problem" })
    add("host", line.host, "hosts")
    add("server block", line.serverName, "serverNames")
    add("server", line.server, "servers")
    add("upstream", line.upstream, "upstreams", { label: upstreamLabel?.trim() || undefined })
    add("source format", line.logFormat, "logFormats")
    add("context", line.context, "contexts")
    startSection("Request")
    add("method", line.method, "methods")
    add("HTTP version", line.httpVersion, "httpVersions")
    const connection = line.connection
    if (connection != null && Number.isSafeInteger(connection) && connection >= 0) {
      targets.push(
        listFilterTarget<ErrorLogFilterState, number>({
          noun: "connection",
          value: connection,
          label: `*${connection}`,
          filters,
          setFilters,
          includeKey: "connections",
          excludeKey: "connectionsExclude",
        }),
      )
    }
    startSection("Client")
    targets.push(...countryTarget(line, filters, setFilters, "countryCodes", "countryCodesExclude"))
    add("city", line.city, "cities")
    targets.push(...asnTarget({ asn: line.autonomousSystemNumber }, filters, setFilters))
    return grouped()
  }
}
