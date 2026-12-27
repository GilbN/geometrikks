import type { Feature, Polygon } from "geojson"
import { canonicalIp } from "./ip-prefix"

export interface AccuracyEstimate {
  ipAddress: string
  minAccuracyRadiusKm?: number | null
  maxAccuracyRadiusKm?: number | null
}

export function radiusLabel(estimate: AccuracyEstimate) {
  const { minAccuracyRadiusKm: min, maxAccuracyRadiusKm: max } = estimate
  if (!max || max <= 0) return null
  return min && min > 0 && min < max ? `${min}–${max} km` : `${max} km`
}

export function sameEstimate(a: AccuracyEstimate | null, b: AccuracyEstimate) {
  return (
    !!a &&
    canonicalIp(a.ipAddress) === canonicalIp(b.ipAddress) &&
    radiusLabel(a) === radiusLabel(b)
  )
}

type Point = [number, number]
const rad = Math.PI / 180

export function accuracyCircle([lng, lat]: Point, radiusKm: number) {
  const distance = radiusKm / 6371
  const phi = lat * rad
  // A cap that crosses a pole has no closed outline on a Mercator map.
  if (!(distance > 0) || Math.abs(phi) + distance >= Math.PI / 2) return null
  const ring: Point[] = []
  for (let i = 0; i < 128; i++) {
    const bearing = (i * 2 * Math.PI) / 128
    const y = Math.asin(
      Math.sin(phi) * Math.cos(distance) + Math.cos(phi) * Math.sin(distance) * Math.cos(bearing),
    )
    const dx = Math.atan2(
      Math.sin(bearing) * Math.sin(distance) * Math.cos(phi),
      Math.cos(distance) - Math.sin(phi) * Math.sin(y),
    )
    // MapLibre wraps the tiles. Keeping adjacent longitudes together also gives a short fit across 180°.
    ring.push([lng + dx / rad, y / rad])
  }
  ring.push(ring[0])
  const extent = Math.asin(Math.sin(distance) / Math.cos(phi)) / rad
  const bounds: [Point, Point] = [
    [lng - extent, lat - distance / rad],
    [lng + extent, lat + distance / rad],
  ]
  const area: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: { type: "Polygon", coordinates: [ring] },
  }
  return { area, bounds, east: ring[32] }
}
