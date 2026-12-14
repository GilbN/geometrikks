/** URL codec for the analytics page filters, plus the route's search schema.
 *  It imports no router code, because vitest runs without a DOM. */
import { z } from "zod"
import { trafficSearch } from "./request-investigation"
import type { AnalyticsFilterState } from "@/lib/analytics-filters-context"
import { arrayParam } from "@/lib/url-filters"

// Absent keys mean "default"; navigate() writes undefined for defaults so
// clean states produce clean URLs. Param names match the geo-logs and
// access-logs pages.
export const analyticsSearchSchema = z.object({
  ...trafficSearch,
  country: z.array(z.string()).optional().catch(undefined),
  city: z.array(z.string()).optional().catch(undefined),
  ip: z.array(z.string()).optional().catch(undefined),
  ipx: z.array(z.string()).optional().catch(undefined),
  host: z.array(z.string()).optional().catch(undefined),
  hostx: z.array(z.string()).optional().catch(undefined),
  asn: z.array(z.number().int()).optional().catch(undefined),
  asnx: z.array(z.number().int()).optional().catch(undefined),
  countryx: z.array(z.string()).optional().catch(undefined),
  cityx: z.array(z.string()).optional().catch(undefined),
})

export type AnalyticsSearch = z.infer<typeof analyticsSearchSchema>

// Module-level so their identity is stable across renders.
export function decodeAnalyticsSearch(search: AnalyticsSearch): AnalyticsFilterState {
  return {
    countryCodes: search.country ?? [],
    cities: search.city ?? [],
    ips: search.ip ?? [],
    ipsExclude: search.ipx ?? [],
    hosts: search.host ?? [],
    hostsExclude: search.hostx ?? [],
    asns: search.asn ?? [],
    asnsExclude: search.asnx ?? [],
    countryCodesExclude: search.countryx ?? [],
    citiesExclude: search.cityx ?? [],
  }
}

export function encodeAnalyticsFilters(filters: AnalyticsFilterState): Partial<AnalyticsSearch> {
  return {
    country: arrayParam(filters.countryCodes),
    city: arrayParam(filters.cities),
    ip: arrayParam(filters.ips),
    ipx: arrayParam(filters.ipsExclude),
    host: arrayParam(filters.hosts),
    hostx: arrayParam(filters.hostsExclude),
    asn: arrayParam(filters.asns),
    asnx: arrayParam(filters.asnsExclude),
    countryx: arrayParam(filters.countryCodesExclude),
    cityx: arrayParam(filters.citiesExclude),
  }
}
