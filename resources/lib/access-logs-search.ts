/** URL codec for the access-logs page filters, plus the route's search schema.
 *  Pure module: vitest runs without a DOM, so no router imports here. */
import { z } from "zod"
import { logWindow, statusClass } from "./request-investigation"
import type { AccessLogFilterState } from "@/lib/access-log-filters-context"
import { NO_RECORD, recordSearchShape } from "@/lib/record-search"
import { arrayParam } from "@/lib/url-filters"

export const ACCESS_LOGS_PAGE_SIZES = [10, 20, 50, 100, 200, 500, 1000] as const

// Absent keys mean "default"; navigate() writes undefined for defaults so
// clean states produce clean URLs.
export const accessLogsSearchSchema = z.object({
  logWindow,
  statusClass: statusClass.optional().catch(undefined),
  q: z.string().optional().catch(undefined),
  ip: z.array(z.string()).optional().catch(undefined),
  ipx: z.array(z.string()).optional().catch(undefined),
  host: z.array(z.string()).optional().catch(undefined),
  hostx: z.array(z.string()).optional().catch(undefined),
  server: z.array(z.string()).optional().catch(undefined),
  serverx: z.array(z.string()).optional().catch(undefined),
  logFormat: z.array(z.string()).optional().catch(undefined),
  logFormatx: z.array(z.string()).optional().catch(undefined),
  asn: z.array(z.number().int()).optional().catch(undefined),
  asnx: z.array(z.number().int()).optional().catch(undefined),
  country: z.array(z.string()).optional().catch(undefined),
  countryx: z.array(z.string()).optional().catch(undefined),
  city: z.array(z.string()).optional().catch(undefined),
  cityx: z.array(z.string()).optional().catch(undefined),
  method: z.array(z.string()).optional().catch(undefined),
  methodx: z.array(z.string()).optional().catch(undefined),
  status: z.array(z.number().int()).optional().catch(undefined),
  statusx: z.array(z.number().int()).optional().catch(undefined),
  page: z.number().int().min(1).optional().catch(undefined),
  pageSize: z
    .number()
    .refine((v) => ACCESS_LOGS_PAGE_SIZES.includes(v as (typeof ACCESS_LOGS_PAGE_SIZES)[number]))
    .optional()
    .catch(undefined),
  sort: z
    .enum([
      "timestamp",
      "statusCode",
      "bytesSent",
      "requestTime",
      "method",
      "ipAddress",
      "host",
      "url",
    ])
    .optional()
    .catch(undefined),
  order: z.enum(["asc", "desc"]).optional().catch(undefined),
  ...recordSearchShape,
})

export type AccessLogsSearch = z.infer<typeof accessLogsSearchSchema>

// Module-level so their identity is stable across renders (useUrlFilters
// memoizes on them).
export function decodeAccessLogsSearch(search: AccessLogsSearch): AccessLogFilterState {
  return {
    search: search.q ?? "",
    ips: search.ip ?? [],
    ipsExclude: search.ipx ?? [],
    hosts: search.host ?? [],
    hostsExclude: search.hostx ?? [],
    servers: search.server ?? [],
    serversExclude: search.serverx ?? [],
    logFormats: search.logFormat ?? [],
    logFormatsExclude: search.logFormatx ?? [],
    asns: search.asn ?? [],
    asnsExclude: search.asnx ?? [],
    methods: search.method ?? [],
    methodsExclude: search.methodx ?? [],
    statusClass: search.status?.length ? undefined : search.statusClass,
    statusCodes: search.status ?? [],
    statusCodesExclude: search.statusx ?? [],
    cities: search.city ?? [],
    citiesExclude: search.cityx ?? [],
    countryCodes: search.country ?? [],
    countryCodesExclude: search.countryx ?? [],
  }
}

export function encodeAccessLogFilters(filters: AccessLogFilterState): Partial<AccessLogsSearch> {
  return {
    q: filters.search || undefined,
    ip: arrayParam(filters.ips),
    ipx: arrayParam(filters.ipsExclude),
    host: arrayParam(filters.hosts),
    hostx: arrayParam(filters.hostsExclude),
    server: arrayParam(filters.servers),
    serverx: arrayParam(filters.serversExclude),
    logFormat: arrayParam(filters.logFormats),
    logFormatx: arrayParam(filters.logFormatsExclude),
    asn: arrayParam(filters.asns),
    asnx: arrayParam(filters.asnsExclude),
    country: arrayParam(filters.countryCodes),
    countryx: arrayParam(filters.countryCodesExclude),
    city: arrayParam(filters.cities),
    cityx: arrayParam(filters.citiesExclude),
    method: arrayParam(filters.methods),
    methodx: arrayParam(filters.methodsExclude),
    statusClass: filters.statusCodes.length ? undefined : filters.statusClass,
    status: arrayParam(filters.statusCodes),
    statusx: arrayParam(filters.statusCodesExclude),
  }
}

/** Filter changes always return to page 1, and close the open record. */
export const ACCESS_LOGS_RESET_ON_CHANGE: Partial<AccessLogsSearch> = {
  page: undefined,
  ...NO_RECORD,
}

export function accessLogParams(filters: AccessLogFilterState) {
  const group = filters.statusClass
  return {
    searchString: filters.search || undefined,
    ipAddressIn: arrayParam(filters.ips),
    ipAddressNotIn: arrayParam(filters.ipsExclude),
    methodIn: arrayParam(filters.methods),
    methodNotIn: arrayParam(filters.methodsExclude),
    hostIn: arrayParam(filters.hosts),
    hostNotIn: arrayParam(filters.hostsExclude),
    serverIn: arrayParam(filters.servers),
    serverNotIn: arrayParam(filters.serversExclude),
    logFormatIn: arrayParam(filters.logFormats),
    logFormatNotIn: arrayParam(filters.logFormatsExclude),
    asnIn: arrayParam(filters.asns),
    asnNotIn: arrayParam(filters.asnsExclude),
    cityIn: arrayParam(filters.cities),
    cityNotIn: arrayParam(filters.citiesExclude),
    countryCodeIn: arrayParam(filters.countryCodes),
    countryCodeNotIn: arrayParam(filters.countryCodesExclude),
    statusIn: group
      ? Array.from({ length: 100 }, (_, offset) => group * 100 + offset)
      : arrayParam(filters.statusCodes),
    statusNotIn: arrayParam(filters.statusCodesExclude),
  }
}
