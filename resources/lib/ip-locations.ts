import type { GeoLogEntry } from "@/generated/api/types.gen"

function mergeRadius(a: number | null, b: number | null, merge: (a: number, b: number) => number) {
  if (a == null || b == null) return a ?? b
  return merge(a, b)
}

// Geo Logs groups IPv4 and its mapped IPv6 twin separately, even at the same point.
export function groupIpLocations({
  items = [],
  total,
  offset = 0,
}: {
  items?: GeoLogEntry[]
  total?: number
  offset?: number
}) {
  const places = new Map<number, GeoLogEntry>()
  for (const row of items) {
    const previous = places.get(row.locationId)
    places.set(
      row.locationId,
      previous
        ? {
            ...previous,
            eventCount: previous.eventCount + row.eventCount,
            minAccuracyRadiusKm: mergeRadius(
              previous.minAccuracyRadiusKm,
              row.minAccuracyRadiusKm,
              Math.min,
            ),
            maxAccuracyRadiusKm: mergeRadius(
              previous.maxAccuracyRadiusKm,
              row.maxAccuracyRadiusKm,
              Math.max,
            ),
          }
        : row,
    )
  }
  return {
    items: Array.from(places.values()).sort((a, b) => b.eventCount - a.eventCount),
    complete: offset === 0 && total === items.length,
  }
}

export function canPreview(place: GeoLogEntry) {
  return (
    Number.isSafeInteger(place.locationId) &&
    place.locationId > 0 &&
    Number.isFinite(place.latitude) &&
    Math.abs(place.latitude) <= 90 &&
    Number.isFinite(place.longitude) &&
    Math.abs(place.longitude) <= 180
  )
}

// The request stores no location ID. A second matching city on a later page
// would make the first match ambiguous.
export function requestLocation(
  request: { countryCode: string | null; city: string | null } | null,
  locations?: ReturnType<typeof groupIpLocations>,
) {
  if (!request?.countryCode || !locations?.complete) return
  const matches = locations.items.filter(
    (place) => place.countryCode === request.countryCode && place.city === request.city,
  )
  if (matches.length === 1 && canPreview(matches[0])) return matches[0]
}

export function placeName(place: GeoLogEntry, fullCountry = false) {
  const country = place.countryName || place.countryCode
  return place.city
    ? [place.city, fullCountry ? country : place.countryCode].filter(Boolean).join(", ")
    : country
}
