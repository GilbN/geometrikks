/** localStorage persistence for the map's layer choice, Live toggle,
 *  Satellite switch, desktop controls and attribution pill. */
export const MAP_CONTROLS_STORAGE_KEY = "geometrikks-map-controls"
export const MAP_LAYER_STORAGE_KEY = "geometrikks-map-layer"
export const MAP_LIVE_STORAGE_KEY = "geometrikks-map-live"
export const MAP_ATTRIBUTION_STORAGE_KEY = "geometrikks-map-attribution"
export const MAP_FRAME_RATE_STORAGE_KEY = "geometrikks-map-frame-rate"
export const MAP_SATELLITE_STORAGE_KEY = "geometrikks-map-satellite"

export function loadSatellitePreference(): boolean {
  try {
    return localStorage.getItem(MAP_SATELLITE_STORAGE_KEY) === "true"
  } catch {
    return false
  }
}

export function saveSatellitePreference(enabled: boolean): void {
  try {
    localStorage.setItem(MAP_SATELLITE_STORAGE_KEY, String(enabled))
  } catch {
    // Keep the in-memory preference when storage is unavailable.
  }
}

export function loadFrameRatePreference(): boolean {
  try {
    return localStorage.getItem(MAP_FRAME_RATE_STORAGE_KEY) === "true"
  } catch {
    return false
  }
}

export function saveFrameRatePreference(enabled: boolean): void {
  try {
    localStorage.setItem(MAP_FRAME_RATE_STORAGE_KEY, String(enabled))
  } catch {
    // Keep the in-memory preference when storage is unavailable.
  }
}

export type MapLayer = "heatmap" | "markers" | "banned"

export function loadLayerPreference(): MapLayer {
  try {
    const value = localStorage.getItem(MAP_LAYER_STORAGE_KEY)
    return value === "heatmap" || value === "banned" ? value : "markers"
  } catch {
    return "markers"
  }
}

export function saveLayerPreference(layer: MapLayer): void {
  try {
    localStorage.setItem(MAP_LAYER_STORAGE_KEY, layer)
  } catch {
    // Storage may be blocked; keep the in-memory preference for this session.
  }
}

export function loadLivePreference(): boolean {
  try {
    return localStorage.getItem(MAP_LIVE_STORAGE_KEY) === "true"
  } catch {
    return false
  }
}

export function saveLivePreference(enabled: boolean): void {
  try {
    localStorage.setItem(MAP_LIVE_STORAGE_KEY, String(enabled))
  } catch {
    // Storage may be blocked; keep the in-memory preference for this session.
  }
}

export function loadMapControlsPreference(): boolean {
  try {
    return localStorage.getItem(MAP_CONTROLS_STORAGE_KEY) !== "false"
  } catch {
    return true
  }
}

export function saveMapControlsPreference(expanded: boolean): void {
  try {
    localStorage.setItem(MAP_CONTROLS_STORAGE_KEY, String(expanded))
  } catch {
    // Storage may be blocked. Keep the choice for this visit.
  }
}

export function loadAttributionPreference(): boolean {
  try {
    return localStorage.getItem(MAP_ATTRIBUTION_STORAGE_KEY) !== "false"
  } catch {
    return true
  }
}

export function saveAttributionPreference(expanded: boolean): void {
  try {
    localStorage.setItem(MAP_ATTRIBUTION_STORAGE_KEY, String(expanded))
  } catch {
    // Storage may be blocked; keep the in-memory preference for this session.
  }
}
