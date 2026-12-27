/**
 * Main map component with heatmap and cluster visualization layers.
 */

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { useNavigate, useRouter, useRouterState, useSearch } from "@tanstack/react-router"
import { toast } from "sonner"
import Map, {
  Source,
  Layer,
  MapProvider,
  useMap,
  Marker,
  NavigationControl,
  type MapRef,
  type ViewStateChangeEvent,
} from "react-map-gl/maplibre"
import "maplibre-gl/dist/maplibre-gl.css"
import type { Feature, GeoJsonProperties, Point } from "geojson"
import type { GeoJSONSource, Map as MapLibreMap, MapLayerMouseEvent } from "maplibre-gl"

import {
  useGeoJSON,
  useGlobalTopIPs,
  useRuntimeSettings,
  useBannedLocations,
  useCrowdsecStatus,
  useCrowdsecLiveUpdates,
  useGeoEventFacets,
  useServerLocations,
  useIpLocations,
} from "@/lib/queries"
import {
  beaconLabel,
  buildServerLocationResolver,
  serverBeacons,
  type Coordinate,
  type ServerLocationsData,
} from "@/lib/server-locations"
import {
  desktopFitPadding,
  FIT_PADDING,
  MAP_PANEL_WIDTH,
  initialMapView,
  trafficView,
  trafficWindow,
  WORLD_VIEW,
  type WeightedCoordinate,
} from "@/lib/map-initial-view"
import { useMapStyle } from "./hooks/useMapStyle"
import { useMapStartFailure } from "./hooks/useMapStartFailure"
import { useMapResize } from "./hooks/useMapResize"
import { MapAttribution } from "./MapAttribution"
import { MapStartFailureNotice } from "./MapStartFailureNotice"
import { bannedCountLayer } from "./layers"
import { MapControls, type BannedSummary } from "./MapControls"
import { FOCUS_SETTLED, FOCUSING_ATTRIBUTE } from "./MapDetailPanel"
import {
  measurePillSize,
  pillRightEdge,
  pillWidth,
  rangeChipBottom,
  safeAreaInsets,
  tabBarTop,
} from "./phone-map-actions"
import { MapFrameRate } from "./MapFrameRate"
import { registerTrafficImages } from "./bannedRingImage"
import type { VisionPalette } from "@/lib/color-vision"
import { LivePulses } from "./LivePulses"
import { ServerMarker } from "./ServerMarker"
import { BannedMapPanel, BannedMapPopup } from "./BannedMapPopup"
import { DecisionAlertSheet, type DecisionRef } from "@/components/security/alert-detail-sheet"
import { useRecordLink } from "@/hooks/use-record-link"
import { decisionLookupRecord, parseDecisionAlert } from "@/lib/record-search"
import {
  bannedClusterGroupIds,
  bannedGroupMembers,
  bannedGroupOf,
  indexBannedFeatures,
  topBannedIps,
  type BannedPopupInfo,
} from "@/lib/banned-map"
import {
  clusterIndex,
  nearestFirst,
  predictUnclusteredZoom,
  unclusteredZoom,
} from "@/lib/map-clusters"
import type { TopIPDTO } from "@/lib/api"
import { crowdsecErrorMessage } from "@/lib/crowdsec-errors"
import { CLUSTER_MAX_ZOOM, CLUSTER_RADIUS, TRAFFIC_TARGETS, TrafficSource } from "./TrafficSource"
import { AccuracyLayer } from "./AccuracyLayer"
import { useLocationAccuracy, type AccuracyTarget } from "./hooks/useLocationAccuracy"
import { LocationPanel, MapPopup, popupForLocation, type PopupInfo } from "./MapPopup"
import { LiveRequestCard, LiveRequestPanel, LiveRequestPopup } from "./LiveRequestPopup"
import { LiveVitalsPill } from "./LiveVitalsPill"
import { useMapLiveSlot } from "./map-live-slot"
import { LiveRail } from "./LiveRail"
import { LiveFeedSheet } from "./LiveFeedSheet"
import { MapBackdrop } from "@/components/brand/backdrops"
import { ErrorBanner } from "@/components/error-banner"
import { getDemoTrafficMode } from "@/lib/demo-traffic"
import { decodeMapSearch, encodeMapSearch } from "@/lib/map-filters"
import { useUrlFilters } from "@/hooks/use-url-filters"
import {
  loadLiveOverlays,
  saveLiveOverlays,
  type LiveOverlayPreferences,
} from "@/lib/live-overlays"
import {
  loadMapControlsPreference,
  saveMapControlsPreference,
  loadLayerPreference,
  loadFrameRatePreference,
  saveFrameRatePreference,
  loadLivePreference,
  loadSatellitePreference,
  saveLayerPreference,
  saveLivePreference,
  saveSatellitePreference,
} from "@/lib/map-preferences"
import { LiveTrafficProvider, useLiveTrafficStore } from "@/lib/live-traffic/context"
import type { LiveRequest } from "@/lib/live-traffic/types"
import {
  isPhoneLayout,
  isPhoneSideViewport,
  usePhoneLayout,
  usePhoneMapSide,
} from "@/hooks/use-phone-map"
import { phoneFitPadding } from "@/lib/phone-map-geometry"
import { useCoverBar, useCoverToasts } from "@/lib/phone-chrome"
import { useOverlayEntry } from "@/lib/overlay-history"
import { MAPLIBRE_WORKER_URL } from "@/lib/maplibre-worker"

export type LayerType = "heatmap" | "markers" | "banned"

type LocationPopup = PopupInfo & AccuracyTarget & { fromPreview?: boolean }
type PreviewVisit = {
  index: number
  popup: LocationPopup | null
  banned: BannedPopupInfo | null
  live: LiveRequest | null
  panelOpen: boolean
  showMarkers: boolean
  pending?: { id: number; center: Coordinate; accuracy?: AccuracyTarget["previewAccuracy"] }
}
export type MapProjection = "mercator" | "globe"

/** Each location weighted by its traffic, for framing the map on it. */
function weightedPoints(
  collection:
    | { features: { geometry: { coordinates: unknown }; properties?: unknown }[] }
    | undefined,
): WeightedCoordinate[] {
  return (collection?.features ?? []).map((feature) => {
    const properties = (feature.properties ?? {}) as { eventCount?: unknown; ipCount?: unknown }
    const weight =
      typeof properties.eventCount === "number"
        ? properties.eventCount
        : typeof properties.ipCount === "number"
          ? properties.ipCount
          : 1
    return { coordinate: feature.geometry.coordinates as Coordinate, weight }
  })
}

function phoneMapPadding(map: HTMLElement) {
  const side = isPhoneSideViewport()
  const insets = safeAreaInsets()
  return phoneFitPadding(FIT_PADDING, {
    side,
    insets,
    topClearance: rangeChipBottom() + 12,
    barTop: tabBarTop(),
    pillWidth: pillWidth(measurePillSize(map)),
    pillEdge: pillRightEdge(side, insets),
  })
}

/** The first view and Fit to data bounds must clear the same panels. */
function fitPadding(map: HTMLElement, controlsExpanded: boolean, railVisible: boolean) {
  if (isPhoneLayout()) return phoneMapPadding(map)
  return desktopFitPadding(map.clientWidth, { controlsExpanded, railVisible })
}

// Placeholder until initialMapView resolves. The map mounts only after that.
const INITIAL_VIEW_STATE = {
  ...WORLD_VIEW,
  pitch: 0,
  bearing: 0,
}

// Past this many points, building the cluster index would stall the click,
// and the landing check does the zooming instead.
const PREDICT_MAX_FEATURES = 20_000

/** The source and layers a focused point renders in, and how to recognise it. */
interface ClusterTarget {
  sourceId: string
  /** The features the source was given, to predict its clustering. */
  features: Feature<Point>[]
  layerIds: string[]
  matches: (properties: GeoJsonProperties) => boolean
}

/** Whether the camera centre is within `tolerance` pixels of `center`. */
function isCentredOn(map: MapLibreMap, center: Coordinate, tolerance: number) {
  // The camera may have crossed the antimeridian, so compare wrapped.
  const here = map.project(map.getCenter().wrap())
  const there = map.project(center)
  return Math.hypot(here.x - there.x, here.y - there.y) < tolerance
}

function markerTarget(features: Feature<Point>[], locationId: number): ClusterTarget {
  return {
    sourceId: "geo-data",
    features,
    layerIds: ["clusters", "unclustered-point"],
    matches: (properties) => properties?.id === locationId,
  }
}

const ROUTE_EFFECTS_STORAGE_KEY = "geometrikks-route-effects-enabled"
const MAP_PROJECTION_STORAGE_KEY = "geometrikks-map-projection"
const SERVER_MARKERS_STORAGE_KEY = "geometrikks-server-markers-enabled"

function loadRouteEffectsPreference(): boolean {
  try {
    return localStorage.getItem(ROUTE_EFFECTS_STORAGE_KEY) !== "false"
  } catch {
    return true
  }
}

function loadServerMarkersPreference(): boolean {
  try {
    return localStorage.getItem(SERVER_MARKERS_STORAGE_KEY) !== "false"
  } catch {
    return true
  }
}

function loadMapProjectionPreference(): MapProjection {
  try {
    return localStorage.getItem(MAP_PROJECTION_STORAGE_KEY) === "globe" ? "globe" : "mercator"
  } catch {
    return "mercator"
  }
}

const LIVE_TARGETS = ["live-origin-core", "live-packet-core", "live-decision"]
const BANNED_TARGETS = ["banned-count"]

function MapImages({ live, mapPalette }: { live: boolean; mapPalette: VisionPalette }) {
  const { current: map } = useMap()
  useEffect(() => {
    if (map) return registerTrafficImages(map.getMap(), mapPalette, live)
  }, [map, mapPalette, live])
  return null
}

function PanelHistory({ depth, close }: { depth: number; close: () => void }) {
  useOverlayEntry(`map-detail-${depth}`, true, close)
  return null
}

function GeoMapInner({
  liveMode,
  onLiveModeChange,
}: {
  liveMode: boolean
  onLiveModeChange: (enabled: boolean) => void
}) {
  const demoTrafficMode = getDemoTrafficMode()
  const mapRef = useRef<MapRef>(null)
  const [satellite, setSatellite] = useState(loadSatellitePreference)
  useEffect(() => saveSatellitePreference(satellite), [satellite])
  const {
    mapStyle,
    mapPalette,
    traffic,
    transformRequest,
    satelliteAvailable,
    satelliteFailed,
    ready: mapReady,
  } = useMapStyle({ satellite })
  const { heatmap, countGradient } = traffic
  const { failure: mapFailure, onError: onMapError } = useMapStartFailure()
  const isMobile = usePhoneLayout()
  const liveSlot = useMapLiveSlot()
  const phoneSide = usePhoneMapSide()
  const search = useSearch({ from: "/map" })
  const navigate = useNavigate({ from: "/map" })
  const router = useRouter()
  // The router keeps the map mounted until the next page has loaded, so a
  // late rewrite of the URL can land on that page's history entry and turn
  // it into the map. The pathname reruns a focus skipped that way when Back
  // returns to the map before it unmounts.
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const isMapCurrent = useCallback(
    () => pathname === "/map" && router.latestLocation.pathname === "/map",
    [pathname, router],
  )
  const { filters, setFilters } = useUrlFilters({
    search,
    navigate,
    decode: decodeMapSearch,
    encode: encodeMapSearch,
  })
  const selectedServers = filters.servers
  const selectedCountries = filters.countryCodes
  const selectedCities = filters.cities
  const onServersChange = useCallback(
    (values: string[]) => setFilters((prev) => ({ ...prev, servers: values })),
    [setFilters],
  )
  const onCountriesChange = useCallback(
    (values: string[]) => setFilters((prev) => ({ ...prev, countryCodes: values })),
    [setFilters],
  )
  const onCitiesChange = useCallback(
    (values: string[]) => setFilters((prev) => ({ ...prev, cities: values })),
    [setFilters],
  )
  // The saved choice survives a disabled integration, but the map falls back
  // to markers until the status query confirms CrowdSec is enabled. A loading
  // or failed status request is not the same as disabled.
  const [layerPreference, setLayerPreference] = useState<LayerType>(loadLayerPreference)
  const {
    data: crowdsecStatus,
    isError: statusError,
    error: statusErrorDetail,
    refetch: refetchStatus,
  } = useCrowdsecStatus()
  const index = useRouterState({ select: (state) => state.location.state.__TSR_index })
  const [visits, setVisits] = useState<PreviewVisit[]>([])
  const visit = visits.at(-1)
  const activeLayer: LayerType =
    visit?.showMarkers || (layerPreference === "banned" && crowdsecStatus?.enabled === false)
      ? "markers"
      : layerPreference
  useCrowdsecLiveUpdates(activeLayer === "banned")
  const {
    data: geojson,
    isLoading: isLoadingGeoJSON,
    isError,
    error,
  } = useGeoJSON({
    enabled: activeLayer !== "banned",
    countryCodes: selectedCountries,
    cities: selectedCities,
    servers: selectedServers,
  })
  const { data: facets, isLoading: facetsLoading } = useGeoEventFacets()
  const serverOptions = facets?.servers ?? []
  const { data: globalTopIPs, isLoading: isLoadingTopIPs } = useGlobalTopIPs({
    enabled: activeLayer !== "banned",
  })
  const { data: runtimeSettings, isPending: runtimeSettingsPending } = useRuntimeSettings()
  const defaultServerLocation = useMemo<Coordinate | null>(() => {
    const latitude = runtimeSettings?.map.serverLatitude
    const longitude = runtimeSettings?.map.serverLongitude
    return typeof latitude === "number" && typeof longitude === "number"
      ? [longitude, latitude]
      : null
  }, [runtimeSettings])
  const { data: serverLocations, isPending: serverLocationsPending } = useServerLocations()
  // Falls back to this instance's own location while server-locations is
  // unavailable (DB-degraded 500, or just the first fetch in flight) so
  // beacons don't go empty and flash in once the query resolves.
  const serverLocationsData = useMemo<ServerLocationsData | undefined>(
    () =>
      serverLocations ??
      (defaultServerLocation
        ? {
            locations: [],
            default: { latitude: defaultServerLocation[1], longitude: defaultServerLocation[0] },
          }
        : undefined),
    [serverLocations, defaultServerLocation],
  )
  const resolveDestination = useMemo(
    () => buildServerLocationResolver(serverLocationsData),
    [serverLocationsData],
  )
  const beacons = useMemo(() => serverBeacons(serverLocationsData), [serverLocationsData])

  const isLoading = isLoadingGeoJSON || isLoadingTopIPs

  const [initialView, setInitialView] = useState(INITIAL_VIEW_STATE)
  // The map mounts once the first view is known, so it doesn't open on a
  // placeholder and jump. On failure, both queries settle after one retry.
  const [initialViewResolved, setInitialViewResolved] = useState(false)
  const mapContainerRef = useRef<HTMLDivElement>(null)
  const mapResizeRef = useMapResize(mapRef)
  const [projection, setProjection] = useState<MapProjection>(loadMapProjectionPreference)
  const [routeEffectsEnabled, setRouteEffectsEnabled] = useState(loadRouteEffectsPreference)
  const [frameRateEnabled, setFrameRateEnabled] = useState(loadFrameRatePreference)
  useEffect(() => saveFrameRatePreference(frameRateEnabled), [frameRateEnabled])
  const [serverMarkersEnabled, setServerMarkersEnabled] = useState(loadServerMarkersPreference)
  const [liveOverlays, setLiveOverlays] = useState<LiveOverlayPreferences>(loadLiveOverlays)
  const [controlsExpanded, setControlsExpanded] = useState(loadMapControlsPreference)
  const [mapWidth, setMapWidth] = useState(0)
  const [targetLocation, setPopup] = useState<
    LocationPopup | Omit<AccuracyTarget, "properties"> | null
  >(null)
  const popup = targetLocation && "properties" in targetLocation ? targetLocation : null
  const accuracy = useLocationAccuracy(activeLayer === "markers" ? targetLocation : null)

  const dockRight = isMobile ? 0 : controlsExpanded ? MAP_PANEL_WIDTH + 24 : 68
  const dockBelow = !isMobile && mapWidth - dockRight < 490
  // Keep room for the selected location and its circle. The rail returns with the saved preference.
  const railFits = mapWidth - dockRight - (MAP_PANEL_WIDTH + 24) >= (popup ? 530 : 180)
  const railCovered = !isMobile && !!accuracy.selected && !railFits
  const railVisible = liveMode && !isMobile && liveOverlays.rail && !railCovered

  // Flies to a Top IPs row or the inspector's ?focus target at the zoom
  // where it leaves its cluster, then checks the landing against the
  // rendered clusters and zooms on if the map still clusters it. The camera
  // moves carry the generation. Any other move start, a map click or a
  // closed popup cancels the check.
  const focusGeneration = useRef(0)
  const stopFocusListeners = useRef<(() => void) | null>(null)
  const cancelFocus = useCallback(() => {
    focusGeneration.current++
    stopFocusListeners.current?.()
    stopFocusListeners.current = null
  }, [])
  useEffect(() => cancelFocus, [cancelFocus])
  const focusOn = useCallback(
    (center: Coordinate, target?: ClusterTarget) => {
      const map = mapRef.current?.getMap()
      if (!map) return
      cancelFocus()
      const generation = focusGeneration.current
      const eventData = { focusGeneration: generation }
      let landingZoom = Math.max(map.getZoom(), 7)
      // Predicts the zoom where the target leaves its cluster from the index
      // the source builds, so one flight lands there.
      if (target && target.features.length <= PREDICT_MAX_FEATURES) {
        const index = clusterIndex(target.features, CLUSTER_RADIUS, CLUSTER_MAX_ZOOM)
        const maxZoom = Math.min(CLUSTER_MAX_ZOOM + 1, map.getMaxZoom())
        landingZoom = predictUnclusteredZoom(index, center, target.matches, landingZoom, maxZoom)
      }
      const arrived = isCentredOn(map, center, 2) && Math.abs(map.getZoom() - landingZoom) < 0.01
      if (target) {
        let passes = 0
        let timer: number | undefined
        let stopped = false
        // Runs once. A descent that resolves after a newer focus started must
        // not clear the newer one's attribute.
        const stop = () => {
          if (stopped) return
          stopped = true
          window.clearTimeout(timer)
          map.off("moveend", onMoveEnd)
          map.off("render", settle)
          map.getContainer().removeAttribute(FOCUSING_ATTRIBUTE)
        }
        // A phone's MapDetailPanel waits for this before panning its point
        // into view, since its pan would cancel the descent.
        const finish = () => {
          stop()
          if (generation === focusGeneration.current)
            map.getContainer().dispatchEvent(new Event(FOCUS_SETTLED))
        }
        // Waits for the target source, not map idle. The live routes animate
        // their own source, which can hold idle off indefinitely.
        const settle = () => {
          const source = map.getSource<GeoJSONSource>(target.sourceId)
          const layers = target.layerIds.filter((id) => map.getLayer(id))
          if (!source || layers.length === 0) return finish()
          // react-map-gl holds the camera at the last rendered view state until
          // React catches up, so wait for the landing to arrive. An ease comes
          // in from below, so a lagging 6.998 still draws zoom 6 tiles. A
          // flight a gesture cut short never arrives and runs into the timeout.
          const zoom = map.getZoom()
          const landed =
            isCentredOn(map, center, 2) &&
            Math.floor(zoom) === Math.floor(landingZoom) &&
            Math.abs(zoom - landingZoom) < 0.01
          if (!landed || !map.isSourceLoaded(target.sourceId)) return
          window.clearTimeout(timer)
          map.off("render", settle)
          // A cluster is drawn at its members' centroid, up to four radii away
          // from a member.
          const candidates = nearestFirst(
            map.queryRenderedFeatures({ layers }),
            center,
            zoom,
            CLUSTER_RADIUS * 4,
          )
          const maxZoom = Math.min(CLUSTER_MAX_ZOOM + 1, map.getMaxZoom())
          unclusteredZoom(source, candidates, target.matches, zoom, maxZoom)
            .then((next) => {
              const current =
                generation === focusGeneration.current && source === map.getSource(target.sourceId)
              // The landing is checked again after each zoom-in, in case the
              // tiles at that zoom still cluster the target.
              if (current && next !== undefined && next > zoom && passes++ < 3) {
                landingZoom = next
                map.easeTo({ center, zoom: next, duration: 800 }, eventData)
              } else {
                finish()
              }
            })
            // A data refresh mid-descent retires the cluster ids. The camera
            // stays where it landed.
            .catch(finish)
        }
        const onMoveEnd = (event: unknown) => {
          if ((event as { focusGeneration?: number }).focusGeneration !== generation) return
          map.on("render", settle)
          map.triggerRepaint()
          window.clearTimeout(timer)
          timer = window.setTimeout(finish, 3000)
        }
        // Registered before the flight: with reduced motion, flyTo jumps and
        // fires moveend synchronously.
        map.on("moveend", onMoveEnd)
        stopFocusListeners.current = stop
        map.getContainer().setAttribute(FOCUSING_ATTRIBUTE, "")
      }
      map.flyTo({ center, zoom: landingZoom, duration: arrived ? 0 : 1500 }, eventData)
    },
    [cancelFocus],
  )
  const onMoveStart = useCallback(
    (event: ViewStateChangeEvent) => {
      if ((event as { focusGeneration?: number }).focusGeneration !== focusGeneration.current)
        cancelFocus()
    },
    [cancelFocus],
  )

  const liveStore = useLiveTrafficStore()
  const [livePopup, setLivePopup] = useState<LiveRequest | null>(null)
  const [feedOpen, setFeedOpen] = useState(false)
  // vaul cannot turn an open drawer around, so a rotation closes the feed.
  useEffect(() => setFeedOpen(false), [phoneSide])
  // The IP inspector navigates here with ?focus=<locationId> and the data
  // filters cleared, so the feature is in this payload once it loads. The
  // GeoJSON can arrive from the query cache before the map has a style, so
  // the fly-to also waits for the map's load event.
  const [mapLoaded, setMapLoaded] = useState(false)
  const focusId = search.focus
  // Callers that only know an address arrive with ?focusIp=<ip>; resolve it
  // to the IP's busiest location in range and rewrite it as ?focus so the
  // fly-to below takes over. The rows come sorted by event count.
  const focusIp = search.focusIp
  const focusIpQuery = useIpLocations(focusIp)
  useEffect(() => {
    if (focusIp === undefined || focusIpQuery.isPending || !isMapCurrent()) return
    const locationId = focusIpQuery.data?.items?.[0]?.locationId
    if (focusIpQuery.isError) {
      toast.error("Could not look up the IP", {
        description: `The locations for ${focusIp} failed to load.`,
      })
    } else if (locationId === undefined) {
      toast.info("IP not on the map", {
        description: `${focusIp} has no geo events in the selected time range.`,
      })
    }
    void navigate({
      search: (prev) => ({ ...prev, focusIp: undefined, focus: locationId }),
      replace: true,
    })
  }, [
    focusIp,
    focusIpQuery.isPending,
    focusIpQuery.isError,
    focusIpQuery.data,
    navigate,
    isMapCurrent,
  ])

  const bannedQuery = useBannedLocations(activeLayer === "banned", {
    countryCodes: selectedCountries,
    cities: selectedCities,
    servers: selectedServers,
  })
  const bannedLocations = bannedQuery.data
  const bannedIndex = useMemo(() => indexBannedFeatures(bannedLocations), [bannedLocations])
  const bannedTopIps = useMemo(() => topBannedIps(bannedLocations), [bannedLocations])
  // The selection stores group ids, not IPs, so the popup follows the current
  // data. A refetch that unbans one IP drops it from the list, and a group
  // that disappears closes the popup, with no effect per data change.
  const [bannedPopup, setBannedPopup] = useState<BannedPopupInfo | null>(null)
  const recordLink = useRecordLink()
  const openDecisionAlert = useCallback(
    (decision: DecisionRef) =>
      recordLink.open(decisionLookupRecord({ decisionId: decision.id, ip: decision.ip })),
    [recordLink],
  )
  // The endpoints need machine credentials.
  const decisionAlert = crowdsecStatus?.writeEnabled ? parseDecisionAlert(recordLink.search) : null
  const bannedPopupIps = useMemo(
    () => (bannedPopup ? bannedGroupMembers(bannedPopup.groupIds, bannedIndex) : []),
    [bannedPopup, bannedIndex],
  )
  // Bumped by every selection change so an async cluster expansion started
  // before it cannot reopen a popup the user has since dismissed.
  const clickGeneration = useRef(0)
  const closeBannedPopup = useCallback(() => {
    clickGeneration.current++
    cancelFocus()
    setBannedPopup(null)
  }, [cancelFocus])
  const changeLayer = useCallback(
    (layer: LayerType) => {
      setVisits((current) =>
        current.map((entry) => ({ ...entry, showMarkers: false, pending: undefined })),
      )
      setPopup(null)
      setLayerPreference(layer)
      closeBannedPopup()
    },
    [closeBannedPopup],
  )
  const bannedSummary: BannedSummary = {
    stats: bannedLocations?.stats,
    loading: bannedQuery.isPending && !statusError,
    error:
      bannedQuery.isError || statusError
        ? crowdsecErrorMessage(bannedQuery.error ?? statusErrorDetail, "Try again in a moment.")
        : undefined,
    unreachable: crowdsecStatus?.lapiReachable === false,
    onRetry: () => {
      void refetchStatus()
      void bannedQuery.refetch()
    },
  }
  // A preview can start on this very map. Back must uncover the selection
  // under the inspector even when the map never unmounts.
  if (visit && index < visit.index) {
    setVisits(visits.slice(0, -1))
    setPopup(visit.popup ? { ...visit.popup, previewAccuracy: null } : null)
    setBannedPopup(visit.banned)
    setLivePopup(liveMode ? visit.live : null)
  }
  const startPreview = useEffectEvent(
    (id: number, center: Coordinate, estimate?: AccuracyTarget["previewAccuracy"]) => {
      const panelOpen =
        isMobile &&
        !!(
          livePopup ||
          (activeLayer === "banned" && bannedPopup && bannedPopupIps.length) ||
          (activeLayer === "markers" && popup && !popup.fromPreview)
        )
      setVisits([
        ...visits,
        {
          index,
          popup,
          banned: bannedPopup,
          live: livePopup,
          panelOpen,
          showMarkers: true,
          pending: { id, center, accuracy: estimate },
        },
      ])
      closeBannedPopup()
      setPopup(null)
      setLivePopup(null)
    },
  )
  const overlay = useRouterState({ select: (state) => state.location.state.overlay })
  const pending = visit?.pending
  useEffect(() => {
    if (!isMapCurrent() || router.latestLocation.search.focus !== focusId) return
    const state = router.latestLocation.state
    // Consume the preview before a filter replace can drop its coordinates
    // or a phone drawer can copy the focus onto another history entry.
    if (focusId !== undefined && state.locationPreview) {
      if (!state.overlay && visit?.index !== index) {
        startPreview(focusId, state.locationPreview, state.locationAccuracy)
        void navigate({ search: (prev) => ({ ...prev, focus: undefined }), replace: true })
      }
      return
    }
    const target = focusId ?? pending?.id
    if (target === undefined || (focusId === undefined && overlay)) return
    const preview = focusId === undefined ? pending?.center : undefined
    if (activeLayer === "banned") {
      changeLayer("markers")
      return
    }
    if (!mapLoaded || isLoadingGeoJSON || (!geojson && !(preview && isError))) return
    const estimate = preview ? pending?.accuracy : undefined
    const location = popupForLocation(geojson, target)
    setLivePopup(null)
    if (location && geojson) {
      setPopup({ ...location, fromPreview: !!preview, previewAccuracy: estimate })
      if (!estimate?.maxAccuracyRadiusKm)
        focusOn(
          [location.longitude, location.latitude],
          markerTarget(geojson.features as unknown as Feature<Point>[], target),
        )
    } else {
      setPopup(null)
      // The map can still have a cached response from before the first hit.
      if (preview) {
        if (estimate?.maxAccuracyRadiusKm) {
          setPopup({ longitude: preview[0], latitude: preview[1], previewAccuracy: estimate })
        } else {
          focusOn(preview)
        }
        toast.info("Showing the approximate location without a traffic marker.")
      } else {
        toast.info("Location not on the map", {
          description: "It has no geo events in the selected time range.",
        })
      }
    }
    if (pending) {
      setVisits((current) =>
        current.map((entry) =>
          entry.pending === pending ? { ...entry, pending: undefined } : entry,
        ),
      )
    }
    if (focusId !== undefined) {
      void navigate({ search: (prev) => ({ ...prev, focus: undefined }), replace: true })
    }
  }, [
    focusId,
    index,
    visit?.index,
    overlay,
    pending,
    isError,
    changeLayer,
    router,
    activeLayer,
    geojson,
    isLoadingGeoJSON,
    mapLoaded,
    navigate,
    focusOn,
    isMapCurrent,
  ])
  const fitData = activeLayer === "banned" ? bannedLocations : geojson
  const mercatorZoomRef = useRef(INITIAL_VIEW_STATE.zoom)

  useEffect(() => {
    // A phone opens on the traffic rather than the server locations, so it
    // waits for the traffic too. A portrait screen framed on the servers
    // alone often shows none of it.
    if (initialViewResolved || runtimeSettingsPending || serverLocationsPending) return
    const defaultView = runtimeSettings?.map.defaultView
    const onTraffic = isMobile && !defaultView
    if (onTraffic && isLoadingGeoJSON) return
    const container = mapContainerRef.current
    if (!container) return
    const rect = container.getBoundingClientRect()
    const size = { width: rect.width, height: rect.height }
    const padding = fitPadding(container, controlsExpanded, railVisible)
    const view =
      (onTraffic ? trafficView(weightedPoints(geojson), size, padding) : null) ??
      initialMapView({
        defaultView,
        serverLocations: serverLocationsData,
        selectedServers,
        size,
        padding,
      })
    setInitialView((previous) => ({ ...previous, ...view }))
    mercatorZoomRef.current = view.zoom
    setInitialViewResolved(true)
  }, [
    initialViewResolved,
    runtimeSettingsPending,
    serverLocationsPending,
    runtimeSettings,
    serverLocationsData,
    selectedServers,
    isLoadingGeoJSON,
    geojson,
    isMobile,
    controlsExpanded,
    railVisible,
  ])

  useEffect(() => {
    try {
      localStorage.setItem(ROUTE_EFFECTS_STORAGE_KEY, String(routeEffectsEnabled))
    } catch {
      // Storage may be blocked; keep the in-memory preference for this session.
    }
  }, [routeEffectsEnabled])

  useEffect(() => {
    try {
      localStorage.setItem(SERVER_MARKERS_STORAGE_KEY, String(serverMarkersEnabled))
    } catch {
      // Storage may be blocked; keep the in-memory preference for this session.
    }
  }, [serverMarkersEnabled])

  useEffect(() => {
    try {
      localStorage.setItem(MAP_PROJECTION_STORAGE_KEY, projection)
    } catch {
      // Storage may be blocked; keep the in-memory preference for this session.
    }
  }, [projection])

  useEffect(() => {
    saveLiveOverlays(liveOverlays)
  }, [liveOverlays])

  useEffect(() => {
    saveLayerPreference(layerPreference)
  }, [layerPreference])

  // Live off tears down the store; any live-only UI referencing it must go
  // too, or a popup stays pinned to the map after the request it describes
  // is gone.
  useEffect(() => {
    if (!liveMode) {
      setLivePopup(null)
      setFeedOpen(false)
    }
  }, [liveMode])

  // Filter options come from the last UNFILTERED result (a second query just
  // for options would be wasteful), held in a ref so the option lists don't
  // shrink to the filtered subset while a filter is active.
  // Options come from the facets endpoint, not the geojson payload: with
  // URL-restored filters the first geojson response is already filtered, so
  // deriving options from it would leave the comboboxes empty after reload.
  const filterOptions = useMemo(() => {
    const countryLabels: Record<string, string> = {}
    const countryNames: Record<string, string> = {}
    for (const c of facets?.countries ?? []) {
      // Display "<name> (<code>)" but keep the code as the option value,
      // since the value feeds useGeoJSON({ countryCodes }).
      countryLabels[c.code] = c.name ? `${c.name} (${c.code})` : c.code
      if (c.name) countryNames[c.code] = c.name
    }
    return {
      // Sort country codes by their display label.
      countries: Object.keys(countryLabels).sort((a, b) =>
        countryLabels[a].localeCompare(countryLabels[b]),
      ),
      cities: [...(facets?.cities ?? [])].sort(),
      countryLabels,
      countryNames,
    }
  }, [facets])

  // Fit the map to the data: all of it when it fits across the map, else
  // the stretch of longitude with the most traffic. A plain bounding box
  // of traffic from the US to Japan centred a phone on the South Atlantic.
  const fitToBounds = useCallback(() => {
    if (!fitData?.features.length || !mapRef.current) return
    const container = mapRef.current.getContainer()
    const rect = container.getBoundingClientRect()
    const padding = fitPadding(container, controlsExpanded, railVisible)
    const window = trafficWindow(
      weightedPoints(fitData),
      { width: rect.width, height: rect.height },
      padding,
    )
    if (!window) return
    let south = Infinity
    let north = -Infinity
    for (const [, latitude] of window.coordinates) {
      south = Math.min(south, latitude)
      north = Math.max(north, latitude)
    }
    // fitBounds frames the window the way the projection draws it (the globe
    // included) and turns the map north-up again.
    mapRef.current.fitBounds(
      [
        [window.west, south],
        [window.east, north],
      ],
      // pitch 0: the zoom assumes a flat map. linear: ease, rather than fly out and back in.
      { padding, maxZoom: 12, duration: 1000, pitch: 0, linear: true },
    )
  }, [fitData, controlsExpanded, railVisible])

  const flyToCoordinate = useCallback((coordinates: Coordinate) => {
    mapRef.current?.flyTo({
      center: coordinates,
      zoom: 7,
      duration: 1500,
    })
  }, [])

  // With exactly one server selected, the recenter target is that server's
  // own location when it resolves; otherwise (including an unresolved single
  // server) it falls back to the instance-wide default.
  const recenterTarget = useMemo<Coordinate | null>(() => {
    if (selectedServers.length === 1) {
      return resolveDestination(selectedServers[0]) ?? defaultServerLocation
    }
    return defaultServerLocation
  }, [selectedServers, resolveDestination, defaultServerLocation])

  const goToServerLocation = useCallback(() => {
    if (!recenterTarget) return
    flyToCoordinate(recenterTarget)
  }, [recenterTarget, flyToCoordinate])

  const changeProjection = useCallback(
    (nextProjection: MapProjection) => {
      if (nextProjection === projection) return

      if (nextProjection === "globe") {
        const currentZoom = mapRef.current?.getZoom() ?? initialView.zoom
        mercatorZoomRef.current = currentZoom
        setProjection("globe")
        mapRef.current?.easeTo({
          zoom: Math.min(currentZoom, 2.2),
          pitch: 0,
          duration: 900,
        })
        return
      }

      setProjection("mercator")
      mapRef.current?.easeTo({
        zoom: mercatorZoomRef.current,
        pitch: 0,
        duration: 900,
      })
    },
    [projection, initialView.zoom],
  )

  const changeLiveOverlay = useCallback((key: keyof LiveOverlayPreferences, enabled: boolean) => {
    setLiveOverlays((previous) => ({ ...previous, [key]: enabled }))
  }, [])

  // Handle map click: live packets first, then the markers layer
  const onClick = useCallback(
    (event: MapLayerMouseEvent) => {
      cancelFocus()
      const generation = ++clickGeneration.current
      setBannedPopup(null)
      const liveFeature = event.features?.find((feature) => LIVE_TARGETS.includes(feature.layer.id))
      if (liveFeature) {
        const requestId = liveFeature.properties?.requestId as string | undefined
        const request = requestId ? liveStore.getRequest(requestId) : undefined
        setPopup(null)
        // An evicted request has no detail left to show; the click still
        // dismisses whatever popup was open, like any other map click.
        setLivePopup(request ?? null)
        return
      }

      // Any click that does not land on a live packet dismisses whichever
      // live popup is open, regardless of the active layer - including the
      // heatmap, which has no marker click handling of its own below.
      setLivePopup(null)

      if (activeLayer === "banned") {
        setPopup(null)
        const feature = event.features?.find((item) => BANNED_TARGETS.includes(item.layer.id))
        if (!feature) return
        const geometry = feature.geometry as Point
        const [longitude, latitude] = geometry.coordinates
        const source = mapRef.current?.getSource("banned-data") as GeoJSONSource | undefined
        if (feature.properties?.cluster && source) {
          // A layer switch recreates the source, so a stale expansion also
          // fails the identity check.
          const isCurrent = () =>
            generation === clickGeneration.current &&
            source === mapRef.current?.getSource("banned-data")
          const clusterId = Number(feature.properties.cluster_id)
          void (async () => {
            try {
              const zoom = await source.getClusterExpansionZoom(clusterId)
              if (!isCurrent()) return
              const map = mapRef.current
              // Expansion past clusterMaxZoom would just stack the leaves.
              // Browse that terminal cluster instead of hiding its members.
              if (map && zoom > map.getZoom() && zoom <= Math.min(14, map.getMaxZoom())) {
                map.easeTo({ center: [longitude, latitude], zoom, duration: 500 })
                return
              }
              const groupIds = await bannedClusterGroupIds(
                source,
                clusterId,
                Number(feature.properties.point_count),
              )
              if (isCurrent() && groupIds.length) setBannedPopup({ longitude, latitude, groupIds })
            } catch {
              if (isCurrent()) toast.error("Could not open this cluster. Try again.")
            }
          })()
          return
        }
        // At high zoom, several distinct groups can still overlap on screen.
        const groupIds = [
          ...new Set(
            event.features
              ?.filter(
                (hit) => BANNED_TARGETS.includes(hit.layer.id) && hit.properties.groupId != null,
              )
              .map((hit) => String(hit.properties.groupId)),
          ),
        ]
        if (groupIds.length) setBannedPopup({ longitude, latitude, groupIds })
        return
      }

      if (activeLayer !== "markers") {
        setPopup(null)
        return
      }

      const features = event.features
      if (!features?.length) {
        setPopup(null)
        return
      }

      const feature = features[0]
      const geometry = feature.geometry as Point

      // Handle cluster click - zoom in
      if (feature.properties?.cluster) {
        setPopup(null)
        const clusterId = feature.properties.cluster_id as number
        const source = mapRef.current?.getSource("geo-data") as GeoJSONSource
        if (source) {
          source
            .getClusterExpansionZoom(clusterId)
            .then((zoom) => {
              mapRef.current?.easeTo({
                center: geometry.coordinates as [number, number],
                zoom: zoom,
                duration: 500,
              })
            })
            .catch(() => {
              // Ignore cluster zoom errors
            })
        }
        return
      }

      setPopup(popupForLocation(geojson, feature.properties.id))
    },
    [activeLayer, liveStore, bannedIndex, geojson],
  )

  const selectTopIp = useCallback(
    (ip: TopIPDTO) => {
      const location = ip.location
      if (!location) return
      closeBannedPopup()
      setLivePopup(null)
      setPopup(null)
      if (activeLayer === "markers") {
        const point = popupForLocation(geojson, location.id)
        if (point && geojson) {
          setPopup(point)
          focusOn(
            [point.longitude, point.latitude],
            markerTarget(geojson.features as unknown as Feature<Point>[], location.id),
          )
          return
        }
      } else if (activeLayer === "banned") {
        const group = bannedGroupOf(ip.ipAddress, bannedIndex)
        if (group) {
          const [lng, lat] = group.geometry.coordinates
          const groupId = group.properties.groupId
          setBannedPopup({ longitude: lng, latitude: lat, groupIds: [groupId] })
          focusOn([lng, lat], {
            sourceId: "banned-data",
            features: bannedLocations?.features ?? [],
            layerIds: BANNED_TARGETS,
            matches: (properties) => properties?.groupId === groupId,
          })
          return
        }
      }
      // Filters can hide the row's location, and the heatmap has no popup.
      focusOn([location.longitude, location.latitude])
    },
    [activeLayer, geojson, bannedIndex, bannedLocations, closeBannedPopup, focusOn],
  )

  const handleLiveSelect = useCallback(
    (request: LiveRequest) => {
      // Only one popup at a time: selecting a live request dismisses any open
      // location popup, matching what a direct packet click does.
      closeBannedPopup()
      setPopup(null)
      setLivePopup(request)
      if (request.coordinates) {
        // replay() notifies LivePulses without storing anything.
        liveStore.replay(request)
        // Bring the origin into view; a popup anchored off-viewport is invisible.
        mapRef.current?.flyTo({
          center: request.coordinates,
          zoom: Math.max(mapRef.current.getZoom(), 5),
          duration: 1200,
        })
      }
    },
    [liveStore, closeBannedPopup],
  )

  // Row tap from the mobile sheet: just the popup and a fly-to, deliberately
  // not handleLiveSelect - replaying an arc under a sheet about to close is
  // noise, and the fly-to is the feedback that matters here.
  const selectFromFeed = useCallback(
    (request: LiveRequest) => {
      closeBannedPopup()
      setPopup(null)
      setLivePopup(request)
      if (request.coordinates) {
        mapRef.current?.flyTo({ center: request.coordinates, zoom: 6, duration: 1200 })
      }
    },
    [closeBannedPopup],
  )

  const bannedOpen = activeLayer === "banned" && bannedPopup !== null && bannedPopupIps.length > 0
  const locationOpen = popup !== null && activeLayer === "markers"
  const closeLocation = () => {
    cancelFocus()
    setPopup(null)
  }
  // On a phone the open popup is a MapDetailPanel over the map, and
  // a ring marks its point instead of the popup's tip.
  const phoneDetailOpen = isMobile && (bannedOpen || locationOpen || livePopup !== null)
  const phoneDetailPoint: Coordinate | null = !isMobile
    ? null
    : bannedOpen
      ? [bannedPopup.longitude, bannedPopup.latitude]
      : locationOpen
        ? [popup.longitude, popup.latitude]
        : (livePopup?.coordinates ?? null)

  useCoverBar(phoneDetailOpen && phoneSide)
  useCoverToasts(phoneDetailOpen && !phoneSide)
  // A preview has its own entry. Keep the original panel registered while
  // it is covered, and let later marker taps push their own entries.
  const closePanel = (depth: number) => {
    // A history jump can skip both the inspector and its original panel.
    if (depth < visits.length) {
      setVisits((current) =>
        current.map((entry, level) =>
          level === depth
            ? { ...entry, panelOpen: false, popup: null, banned: null, live: null }
            : entry,
        ),
      )
      return
    }
    closeBannedPopup()
    setLivePopup(null)
    closeLocation()
  }
  const panelEntries = [
    ...visits.map((entry) => entry.panelOpen),
    phoneDetailOpen && !(locationOpen && popup.fromPreview),
  ]

  const hasBannedLocations = bannedLocations != null
  const interactiveLayerIds = useMemo(
    () => [
      ...(activeLayer === "markers" ? TRAFFIC_TARGETS : []),
      ...(activeLayer === "banned" && hasBannedLocations ? BANNED_TARGETS : []),
      ...(liveMode && routeEffectsEnabled ? LIVE_TARGETS : []),
    ],
    [activeLayer, hasBannedLocations, liveMode, routeEffectsEnabled],
  )

  if (!mapReady || !initialViewResolved) {
    return (
      <div ref={mapContainerRef} className="relative h-full w-full overflow-hidden bg-background">
        <MapBackdrop tone="quiet" />
      </div>
    )
  }

  return (
    <MapProvider>
      {panelEntries.map((open, depth) =>
        open ? <PanelHistory key={depth} depth={depth} close={() => closePanel(depth)} /> : null,
      )}
      <div
        ref={mapResizeRef}
        data-geo-map=""
        data-phone-side={phoneSide ? "" : undefined}
        data-satellite={typeof mapStyle === "string" ? undefined : ""}
        className="h-full w-full relative"
      >
        <Map
          ref={mapRef}
          trackResize={false}
          workerUrl={MAPLIBRE_WORKER_URL}
          initialViewState={initialView}
          onLoad={({ target }) => {
            setMapWidth(target.getContainer().clientWidth)
            setMapLoaded(true)
          }}
          onResize={({ target }) => setMapWidth(target.getContainer().clientWidth)}
          onError={onMapError}
          onMoveStart={onMoveStart}
          onClick={onClick}
          mapStyle={mapStyle}
          transformRequest={transformRequest}
          projection={projection}
          renderWorldCopies={projection === "mercator"}
          interactiveLayerIds={interactiveLayerIds}
          cursor={activeLayer !== "heatmap" ? "pointer" : "grab"}
          attributionControl={false}
        >
          {/* Phones pinch to zoom and turn; the map pill takes this corner. */}
          {!isMobile && <NavigationControl position="bottom-right" showCompass={true} />}
          {frameRateEnabled && <MapFrameRate />}
          {/* On a portrait phone the attribution is a line of text above the
            tab bar. Held sideways it is the compact button at the pill's foot,
            collapsed at first. */}
          <MapAttribution
            key={isMobile && !phoneSide ? "line" : phoneSide ? "side" : "pill"}
            compact={!isMobile || phoneSide}
            startCollapsed={phoneSide}
            foldEsriCredit={(isMobile || phoneSide) && typeof mapStyle !== "string"}
          />

          {geojson && activeLayer !== "banned" && (
            <TrafficSource
              data={geojson}
              traffic={traffic}
              heatmap={activeLayer === "heatmap"}
              selectedId={accuracy.selected ? popup?.properties.id : undefined}
            />
          )}

          {activeLayer === "banned" && bannedLocations && (
            <Source
              id="banned-data"
              type="geojson"
              data={bannedLocations}
              cluster
              clusterMaxZoom={CLUSTER_MAX_ZOOM}
              clusterRadius={CLUSTER_RADIUS}
              clusterProperties={{ ipCount: ["+", ["get", "ipCount"]] }}
            >
              <Layer {...bannedCountLayer(mapPalette)} />
            </Source>
          )}

          <MapImages mapPalette={mapPalette} live={liveMode && routeEffectsEnabled} />

          {/* Live requests travelling from their GeoIP origin to their server's location. */}
          <LivePulses
            mapPalette={mapPalette}
            enabled={liveMode && routeEffectsEnabled}
            resolveDestination={resolveDestination}
          />

          {/* One beacon per server location, plus the default when it is distinct. */}
          {serverMarkersEnabled &&
            beacons.map((beacon) => (
              <ServerMarker
                key={`${beacon.coordinate[0]},${beacon.coordinate[1]}`}
                coordinates={beacon.coordinate}
                label={beaconLabel(beacon)}
                onClick={() => flyToCoordinate(beacon.coordinate)}
              />
            ))}

          {accuracy.selected && (
            <AccuracyLayer
              accuracy={accuracy}
              color={mapPalette.variables["--status-3xx"]}
              cancelFocus={cancelFocus}
              railVisible={railVisible}
              dockRight={dockRight}
              dockBelow={dockBelow}
              standalonePadding={isMobile && !popup ? phoneMapPadding : undefined}
              belowControls={isMobile && (!phoneSide || !!(liveMode && liveSlot))}
            />
          )}
          {phoneDetailPoint && !accuracy.selected && (
            <Marker
              longitude={phoneDetailPoint[0]}
              latitude={phoneDetailPoint[1]}
              anchor="center"
              style={{ pointerEvents: "none" }}
            >
              <span
                aria-hidden
                className="block size-12 rounded-full border-2 border-primary shadow-[0_0_0_6px] shadow-primary/25"
              />
            </Marker>
          )}

          {!isMobile && bannedOpen && (
            <BannedMapPopup
              key={bannedPopup.groupIds.join("|")}
              longitude={bannedPopup.longitude}
              latitude={bannedPopup.latitude}
              ips={bannedPopupIps}
              pointColor={traffic.pointColor}
              onClose={closeBannedPopup}
              onOpenAlert={openDecisionAlert}
            />
          )}

          {!isMobile && locationOpen && (
            <MapPopup
              accuracy={accuracy}
              dockRight={dockRight}
              dockBelow={dockBelow}
              key={`${popup.longitude},${popup.latitude}`}
              longitude={popup.longitude}
              latitude={popup.latitude}
              properties={popup.properties}
              markerColor={traffic.pointColor(popup.properties.eventCount)}
              totalEvents={geojson?.stats.events}
              onClose={closeLocation}
              onOpenAlert={openDecisionAlert}
            />
          )}

          {!isMobile && livePopup && livePopup.coordinates && (
            <LiveRequestPopup
              key={livePopup.id}
              request={livePopup}
              onClose={() => setLivePopup(null)}
              onOpenAlert={openDecisionAlert}
            />
          )}
        </Map>

        {/* A request with no GeoIP match has nowhere on the map to anchor a
          Popup, so its detail renders as a centered card instead - it stays
          reachable from the strip and the sheet alike. */}
        {!isMobile && livePopup && !livePopup.coordinates && (
          <LiveRequestCard
            request={livePopup}
            onClose={() => setLivePopup(null)}
            onOpenAlert={openDecisionAlert}
          />
        )}

        {isMobile && bannedOpen && (
          <BannedMapPanel
            key={bannedPopup.groupIds.join("|")}
            longitude={bannedPopup.longitude}
            latitude={bannedPopup.latitude}
            ips={bannedPopupIps}
            pointColor={traffic.pointColor}
            onClose={closeBannedPopup}
            onOpenAlert={openDecisionAlert}
          />
        )}
        {isMobile && locationOpen && (
          <LocationPanel
            accuracy={accuracy}
            key={`${popup.longitude},${popup.latitude}`}
            longitude={popup.longitude}
            latitude={popup.latitude}
            properties={popup.properties}
            markerColor={traffic.pointColor(popup.properties.eventCount)}
            totalEvents={geojson?.stats.events}
            onClose={closeLocation}
            onOpenAlert={openDecisionAlert}
          />
        )}
        {isMobile && livePopup && (
          <LiveRequestPanel
            key={livePopup.id}
            request={livePopup}
            onClose={() => setLivePopup(null)}
            onOpenAlert={openDecisionAlert}
          />
        )}

        {/* Fly to would clear the map filters and switch off the Banned IPs
          layer, only to land on the IP already in view. */}
        <DecisionAlertSheet state={decisionAlert} showFlyTo={false} onClose={recordLink.close} />

        {railVisible && (
          <LiveRail
            onSelect={handleLiveSelect}
            onClose={() => {
              changeLiveOverlay("rail", false)
              mapRef.current?.getCanvas().focus({ preventScroll: true })
            }}
          />
        )}

        {/* Mobile: the vitals pill is the only way into the feed, so it mounts
          whenever live mode is on regardless of the desktop overlay preference.
          It lives in the range chip's row, which gives it the width the chip leaves. */}
        {liveMode &&
          isMobile &&
          liveSlot &&
          createPortal(
            <div data-live-pill="" className="flex">
              <LiveVitalsPill onOpenFeed={() => setFeedOpen(true)} />
            </div>,
            liveSlot,
          )}

        {liveMode && isMobile && (
          <LiveFeedSheet open={feedOpen} onOpenChange={setFeedOpen} onSelect={selectFromFeed} />
        )}

        {/* Centered like LiveRequestCard so it never collides with the rail,
          the controls panel or the zoom buttons, and the controls stay
          reachable for switching to a layer that still has data. */}
        {mapFailure ? (
          <MapStartFailureNotice failure={mapFailure} />
        ) : (
          isError &&
          activeLayer !== "banned" && (
            <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center p-4">
              <ErrorBanner
                className="pointer-events-auto w-full max-w-md backdrop-blur-[2px]"
                title="Failed to load map data"
                detail={`${(error?.message ?? "Unknown error occurred").replace(/\.$/, "")}. Make sure the backend server is running.`}
              />
            </div>
          )
        )}

        {/* Controls overlay */}
        <MapControls
          expanded={controlsExpanded}
          onExpandedChange={(expanded) => {
            setControlsExpanded(expanded)
            saveMapControlsPreference(expanded)
          }}
          mapPalette={mapPalette}
          volumeGradient={activeLayer === "heatmap" ? heatmap.gradient : countGradient}
          activeLayer={activeLayer}
          onLayerChange={changeLayer}
          projection={projection}
          onProjectionChange={changeProjection}
          satellite={satellite && satelliteAvailable}
          satelliteAvailable={satelliteAvailable}
          satelliteFailed={satelliteFailed}
          onSatelliteChange={setSatellite}
          liveMode={liveMode}
          demoTrafficMode={demoTrafficMode}
          onLiveModeChange={onLiveModeChange}
          liveOverlays={railCovered ? { ...liveOverlays, rail: false } : liveOverlays}
          onLiveOverlayChange={(key, enabled) => {
            if (key === "rail" && enabled && railCovered) accuracy.clear()
            changeLiveOverlay(key, enabled)
          }}
          routeEffectsEnabled={routeEffectsEnabled}
          frameRateEnabled={frameRateEnabled}
          onFrameRateChange={setFrameRateEnabled}
          onRouteEffectsChange={setRouteEffectsEnabled}
          serverLocationAvailable={recenterTarget !== null}
          serverMarkersEnabled={serverMarkersEnabled}
          onServerMarkersChange={setServerMarkersEnabled}
          bannedAvailable={crowdsecStatus?.enabled !== false}
          banned={bannedSummary}
          onFitBounds={fitToBounds}
          onGoToServerLocation={goToServerLocation}
          isLoading={activeLayer === "banned" ? bannedSummary.loading : isLoading}
          featureStats={geojson?.stats ?? { events: 0, countries: 0, cities: 0, locations: 0 }}
          topIPs={activeLayer === "banned" ? bannedTopIps : (globalTopIPs?.topIps ?? [])}
          onSelectIp={selectTopIp}
          phoneDetailOpen={phoneDetailOpen}
          countryOptions={filterOptions.countries}
          countryLabels={filterOptions.countryLabels}
          countryNames={filterOptions.countryNames}
          cityOptions={filterOptions.cities}
          selectedCountries={selectedCountries}
          selectedCities={selectedCities}
          onCountriesChange={onCountriesChange}
          onCitiesChange={onCitiesChange}
          serverOptions={serverOptions}
          selectedServers={selectedServers}
          onServersChange={onServersChange}
          serversLoading={facetsLoading}
        />
      </div>
    </MapProvider>
  )
}

export default function GeoMap() {
  const search = useSearch({ from: "/map" })
  const servers = search.server ?? []
  const [liveMode, setLiveModeState] = useState(() =>
    getDemoTrafficMode() !== "off" ? true : loadLivePreference(),
  )
  const setLiveMode = (enabled: boolean) => {
    setLiveModeState(enabled)
    saveLivePreference(enabled)
  }

  return (
    <LiveTrafficProvider enabled={liveMode} servers={servers}>
      <GeoMapInner liveMode={liveMode} onLiveModeChange={setLiveMode} />
    </LiveTrafficProvider>
  )
}
