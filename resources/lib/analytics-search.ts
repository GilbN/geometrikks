/** URL codec for the analytics page filters, plus the route's search schema.
 *  It imports no router code, because vitest runs without a DOM. */
import { z } from "zod"
import { HTTP_CLASSES } from "./color-vision"
import { trafficSearch } from "./request-investigation"
import type { AnalyticsFilterState } from "@/lib/analytics-filters-context"
import { arrayParam } from "@/lib/url-filters"

export const flowDimensions = ["country", "asn", "server", "host", "status"] as const
export const flowClasses = [...HTTP_CLASSES, "other"] as const
const dimension = z.enum(flowDimensions)
export type Dimension = z.infer<typeof dimension>

const flow = z.object({
  axes: z.tuple([dimension, dimension, dimension]).refine((axes) => new Set(axes).size === 3),
  side: z.union([z.literal(0), z.literal(1)]),
  hideOther: z.literal(true).optional().catch(undefined),
  pins: z.object({
    country: z.string().nullable().optional(),
    asn: z.number().int().nullable().optional(),
    server: z.string().nullable().optional(),
    host: z.string().nullable().optional(),
    status: z.enum(flowClasses).optional(),
  }),
})
export type FlowState = z.infer<typeof flow>

function normalizeFlow(state: FlowState) {
  if (!state.hideOther) return state
  const pins = { ...state.pins }
  for (const axis of flowDimensions) {
    if (pins[axis] === null || (axis === "status" && pins.status === "other")) delete pins[axis]
  }
  return { ...state, pins }
}

// Absent keys mean "default"; navigate() writes undefined for defaults so
// clean states produce clean URLs. Param names match the geo-logs and
// access-logs pages.
export const analyticsSearchSchema = z.object({
  ...trafficSearch,
  flow: flow.transform(normalizeFlow).optional().catch(undefined),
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
