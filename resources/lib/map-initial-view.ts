/**
 * Where the map opens: the configured MAP_DEFAULT_VIEW, else the selected
 * server's location, else every server location in view, else the whole world. Pure; no
 * React or map imports so it stays unit-testable without a DOM.
 */

import {
  buildServerLocationResolver,
  serverBeacons,
  type Coordinate,
  type ServerLocationsData,
} from "@/lib/server-locations"

export interface MapView {
  longitude: number
  latitude: number
  zoom: number
}

export const WORLD_VIEW: MapView = { longitude: 0, latitude: 20, zoom: 1.5 }
/** Zoom for a single server location. It shows the region around it, not
 *  the street. */
export const SERVER_LOCATION_ZOOM = 3
/** Cap for fitting several server locations, so two servers in one city
 *  don't open at street level. */
export const FIT_MAX_ZOOM = 4
export const FIT_PADDING = 60

// MapLibre draws 512px tiles, and Web Mercator ends at this latitude.
const TILE_SIZE = 512
const MAX_LATITUDE = 85.051129

export interface Padding {
  top: number
  right: number
  bottom: number
  left: number
}

// The first view is calculated before either desktop overlay mounts.
export const MAP_PANEL_WIDTH = 240
const PANEL_INSET = MAP_PANEL_WIDTH + 16

export function desktopFitPadding(
  width: number,
  { controlsExpanded, railVisible }: { controlsExpanded: boolean; railVisible: boolean },
): Padding {
  // When the panels meet, fitting into the sliver between them can zoom
  // all the way in on one point. Fall back to the full map in that case.
  const panels = Number(controlsExpanded) + Number(railVisible)
  const gap = width - panels * PANEL_INSET
  const inset = gap >= 2 * FIT_PADDING ? PANEL_INSET : 0
  const margin = Math.min(FIT_PADDING, Math.max(0, Math.floor((width - panels * inset) / 4)))
  return {
    top: FIT_PADDING,
    right: margin + (controlsExpanded ? inset : 0),
    bottom: FIT_PADDING,
    left: margin + (railVisible ? inset : 0),
  }
}

export interface InitialMapViewInput {
  defaultView: MapView | null | undefined
  serverLocations: ServerLocationsData | undefined
  selectedServers: string[]
  /** Map container size in pixels, for fitting several server locations. */
  size: { width: number; height: number }
  /** Pixels to keep server locations away from each edge. Defaults to FIT_PADDING on every side. */
  padding?: Padding
}

export function initialMapView({
  defaultView,
  serverLocations,
  selectedServers,
  size,
  padding = { top: FIT_PADDING, right: FIT_PADDING, bottom: FIT_PADDING, left: FIT_PADDING },
}: InitialMapViewInput): MapView {
  if (defaultView) return defaultView

  // Like the "Go to server location" control, one selected server opens on
  // its own location, or on the default location when it has none.
  if (selectedServers.length === 1) {
    const serverCoordinate = buildServerLocationResolver(serverLocations)(selectedServers[0])
    if (serverCoordinate) return centerOn(serverCoordinate)
  }

  const coordinates = serverBeacons(serverLocations).map((beacon) => beacon.coordinate)
  if (coordinates.length === 0) return WORLD_VIEW
  if (coordinates.length === 1) return centerOn(coordinates[0])
  return fit(coordinates, size, padding)
}

function centerOn([longitude, latitude]: Coordinate): MapView {
  return { longitude, latitude, zoom: SERVER_LOCATION_ZOOM }
}

/** Center and zoom that keep every coordinate inside the padded container.
 *  Uneven padding shifts the center away from the wider side. */
function fit(
  coordinates: Coordinate[],
  size: { width: number; height: number },
  padding: Padding,
  maxZoom = FIT_MAX_ZOOM,
): MapView {
  const [west, east] = longitudeSpan(coordinates.map(([longitude]) => longitude))
  const minX = mercatorX(west)
  const maxX = mercatorX(east)
  let minY = Infinity,
    maxY = -Infinity
  for (const [, latitude] of coordinates) {
    const y = mercatorY(latitude)
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }

  // A container with no room inside the padding hasn't been laid out yet.
  // Fit the plain box there, since a padding shift would only move the
  // server locations away.
  const roomy =
    size.width > padding.left + padding.right && size.height > padding.top + padding.bottom
  const pad = roomy ? padding : { top: 0, right: 0, bottom: 0, left: 0 }
  const width = Math.max(size.width - pad.left - pad.right, 1)
  const height = Math.max(size.height - pad.top - pad.bottom, 1)
  const scaleX = maxX > minX ? width / ((maxX - minX) * TILE_SIZE) : Infinity
  const scaleY = maxY > minY ? height / ((maxY - minY) * TILE_SIZE) : Infinity
  // MapLibre zooms in until the world is at least as tall as the map, so a
  // lower zoom would be overridden with a different framing.
  const minZoom = Math.max(Math.log2(size.height / TILE_SIZE), 0)
  const zoom = Math.max(Math.min(Math.log2(Math.min(scaleX, scaleY)), maxZoom), minZoom)

  // Put the box's middle at the middle of the padded area. That point sits
  // off the container's middle by half the padding difference on each axis.
  const worldSize = TILE_SIZE * 2 ** zoom
  const shiftX = (pad.right - pad.left) / 2 / worldSize
  const shiftY = (pad.bottom - pad.top) / 2 / worldSize
  return {
    longitude: wrapLongitude(((minX + maxX) / 2 + shiftX) * 360 - 180),
    latitude: mercatorLatitude((minY + maxY) / 2 + shiftY),
    zoom,
  }
}

/** Narrowest [west, east] range that holds every longitude. It crosses the
 *  antimeridian when that is shorter, and east then goes past 180. */
function longitudeSpan(longitudes: number[]): [number, number] {
  const sorted = [...longitudes].sort((a, b) => a - b)
  let west = sorted[0]
  let east = sorted[sorted.length - 1]
  // The range leaves out the widest gap between neighbours. Leaving out
  // the gap across the antimeridian gives the plain box, which wins ties.
  let widestGap = sorted[0] + 360 - sorted[sorted.length - 1]
  for (let i = 1; i < sorted.length; i++) {
    const gap = sorted[i] - sorted[i - 1]
    if (gap > widestGap) {
      widestGap = gap
      west = sorted[i]
      east = sorted[i - 1] + 360
    }
  }
  return [west, east]
}

export interface WeightedCoordinate {
  coordinate: Coordinate
  /** How much traffic sits here, such as the location's event count. */
  weight: number
}

/** The stretch of longitude to frame for some traffic: its locations, and
 *  its west and east edges, with east past 180 when it crosses the
 *  antimeridian. Null when there is no traffic. */
export interface TrafficWindow {
  coordinates: Coordinate[]
  west: number
  east: number
}

/**
 * Every location when they fit across the container, otherwise the stretch
 * of longitude that holds the most traffic. A portrait phone shows about
 * half the world at the lowest zoom, so fitting traffic from the US to
 * Japan would leave the middle of the Atlantic on screen.
 */
export function trafficWindow(
  points: readonly WeightedCoordinate[],
  size: { width: number; height: number },
  padding: Padding = {
    top: FIT_PADDING,
    right: FIT_PADDING,
    bottom: FIT_PADDING,
    left: FIT_PADDING,
  },
): TrafficWindow | null {
  if (points.length === 0) return null
  const sorted = points
    .map((point) => ({ ...point, longitude: wrapLongitude(point.coordinate[0]) }))
    .sort((a, b) => a.longitude - b.longitude)
  const count = sorted.length
  // Each point again one turn east, so a window can run across the antimeridian.
  const ring = [
    ...sorted,
    ...sorted.map((point) => ({ ...point, longitude: point.longitude + 360 })),
  ]
  const span = visibleLongitudeSpan(size, padding)

  let bestWeight = -1
  let bestStart = 0
  let bestEnd = 0
  let end = 0
  let weight = 0
  for (let start = 0; start < count; start++) {
    while (end < start + count && ring[end].longitude - ring[start].longitude <= span) {
      weight += ring[end].weight
      end++
    }
    if (weight > bestWeight) {
      bestWeight = weight
      bestStart = start
      bestEnd = end
    }
    weight -= ring[start].weight
  }
  const window = ring.slice(bestStart, bestEnd)
  // The shortest box around the window, not its first and last entries:
  // when everything fits, the window starts at the westernmost location,
  // which can be the long way round the world.
  const [west, east] = longitudeSpan(window.map((point) => wrapLongitude(point.longitude)))
  return { coordinates: window.map((point) => point.coordinate), west, east }
}

/** trafficWindow framed with fit(): a view of the traffic, or null. */
export function trafficView(
  points: readonly WeightedCoordinate[],
  size: { width: number; height: number },
  padding: Padding = {
    top: FIT_PADDING,
    right: FIT_PADDING,
    bottom: FIT_PADDING,
    left: FIT_PADDING,
  },
  maxZoom = FIT_MAX_ZOOM,
): MapView | null {
  const window = trafficWindow(points, size, padding)
  return window ? fit(window.coordinates, size, padding, maxZoom) : null
}

/** Degrees of longitude the padded container shows at the lowest zoom
 *  MapLibre allows for its height. */
function visibleLongitudeSpan(size: { width: number; height: number }, padding: Padding): number {
  const minZoom = Math.max(Math.log2(size.height / TILE_SIZE), 0)
  // Same rule as fit(): a container with no room inside the padding hasn't
  // been laid out, so its padding is ignored rather than leaving a 1px span.
  const roomy =
    size.width > padding.left + padding.right && size.height > padding.top + padding.bottom
  const width = Math.max(roomy ? size.width - padding.left - padding.right : size.width, 1)
  return Math.min((360 * width) / (TILE_SIZE * 2 ** minZoom), 360)
}

function wrapLongitude(longitude: number): number {
  return ((((longitude + 180) % 360) + 360) % 360) - 180
}

/** Web Mercator x, 0 at 180W and 1 at 180E. It goes past 1 east of the antimeridian. */
function mercatorX(longitude: number): number {
  return (longitude + 180) / 360
}

/** Web Mercator y in [0, 1] from north to south. */
function mercatorY(latitude: number): number {
  const clamped = Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, latitude))
  const rad = (clamped * Math.PI) / 180
  return (1 - Math.log(Math.tan(Math.PI / 4 + rad / 2)) / Math.PI) / 2
}

function mercatorLatitude(y: number): number {
  return (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI
}
