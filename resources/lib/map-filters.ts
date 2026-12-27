/** URL codec for the map's data filters (servers/countries/cities), plus the
 *  route's search schema. Pure module: vitest runs without a DOM, so no
 *  router imports here. */
import { z } from "zod"
import { recordSearchShape, type RecordSearch } from "@/lib/record-search"
import { logWindow, type LogWindow } from "./request-investigation"
import { arrayParam } from "@/lib/url-filters"

declare module "@tanstack/history" {
  interface HistoryState {
    locationAccuracy?: import("./geo-accuracy").AccuracyEstimate
    locationPreview?: [number, number]
  }
}

export interface MapFilterState {
  servers: string[]
  countryCodes: string[]
  cities: string[]
}

export interface MapSearch extends Pick<RecordSearch, "record" | "decision" | "decisionIp"> {
  logWindow?: LogWindow
  server?: string[]
  countries?: string[]
  cities?: string[]
  /** Dev-only demo traffic mode; preserved so navigation never strips it. */
  demoTraffic?: string
  /** Location id to fly to and open; set by the IP inspector, cleared by GeoMap once handled. */
  focus?: number
  /** IP to fly to when the caller only knows the address; GeoMap resolves
   *  it to the IP's busiest location in range and rewrites it as `focus`. */
  focusIp?: string
}

/** Search params for a "fly to on the map" navigation. Data filters are
 *  cleared so the target location cannot be filtered off the map; a known
 *  location id wins over resolving the IP. */
export function flyToSearch(ip: string, locationId?: number): Partial<MapSearch> {
  return {
    focus: locationId,
    focusIp: locationId === undefined ? ip : undefined,
    server: undefined,
    countries: undefined,
    cities: undefined,
  }
}

export function decodeMapSearch(search: MapSearch): MapFilterState {
  return {
    servers: search.server ?? [],
    countryCodes: search.countries ?? [],
    cities: search.cities ?? [],
  }
}

export function encodeMapSearch(filters: MapFilterState): Partial<MapSearch> {
  return {
    server: arrayParam(filters.servers),
    countries: arrayParam(filters.countryCodes),
    cities: arrayParam(filters.cities),
  }
}

export const mapSearchSchema = z.object({
  logWindow,
  server: z.array(z.string()).optional().catch(undefined),
  countries: z.array(z.string()).optional().catch(undefined),
  cities: z.array(z.string()).optional().catch(undefined),
  demoTraffic: z.string().optional().catch(undefined),
  focus: z.coerce.number().int().positive().optional().catch(undefined),
  focusIp: z.string().min(1).optional().catch(undefined),
  record: recordSearchShape.record,
  decision: recordSearchShape.decision,
  decisionIp: recordSearchShape.decisionIp,
})
