/**
 * Slim embedded map for the geo-logs page: markers + clusters (shared layer
 * specs from map/layers.ts) with the same location popup as the full map,
 * but no controls overlay or live pulses. Filtered through
 * GeoLogFiltersContext like the rest of the page.
 */
import { useCallback, useEffect, useRef, useState } from "react"
import Map, {
  MapProvider,
  Marker,
  NavigationControl,
  type MapRef,
  type ViewState,
} from "react-map-gl/maplibre"
import "maplibre-gl/dist/maplibre-gl.css"
import type { Point } from "geojson"
import type { GeoJSONSource, MapLayerMouseEvent } from "maplibre-gl"

import { FRAME_SURFACE } from "@/components/data/frame"
import { RefreshFailedBanner } from "@/components/data/refresh-failed-banner"
import { SignalPanel } from "@/components/data/signal-panel"
import { dataState } from "@/components/data/types"
import { useMapStartFailure } from "@/components/map/hooks/useMapStartFailure"
import { useMapStyle } from "@/components/map/hooks/useMapStyle"
import { useMapResize } from "@/components/map/hooks/useMapResize"
import { MapAttribution } from "@/components/map/MapAttribution"
import { useNarrowLayout } from "@/components/data/narrow-layout"
import { TRAFFIC_TARGETS, TrafficSource } from "@/components/map/TrafficSource"
import { AccuracyLayer } from "@/components/map/AccuracyLayer"
import { useLocationAccuracy } from "@/components/map/hooks/useLocationAccuracy"
import {
  LocationPanel,
  MapPopup,
  popupForLocation,
  type PopupInfo,
} from "@/components/map/MapPopup"
import { usePhoneLayout } from "@/hooks/use-phone-map"
import { MapStartFailureNotice } from "@/components/map/MapStartFailureNotice"
import { MAPLIBRE_WORKER_URL } from "@/lib/maplibre-worker"
import { useGeoLogFilters } from "@/lib/geo-log-filters-context"
import { useGeoLogsGeoJSON } from "@/lib/queries"
import { cn } from "@/lib/utils"

// Same starting viewport as the full map page (centered on Europe).
const INITIAL_VIEW_STATE = {
  longitude: 10,
  latitude: 50,
  zoom: 2,
  pitch: 0,
  bearing: 0,
}

export default function GeoLogsMap() {
  const mapRef = useRef<MapRef>(null)
  const mapResizeRef = useMapResize(mapRef)
  const { mapStyle, mapPalette, traffic, transformRequest, ready: mapReady } = useMapStyle()
  const { failure: mapFailure, onError: onMapError } = useMapStartFailure()
  const {
    data: geojson,
    error,
    isLoading,
    isError,
    isPlaceholderData,
    refetch,
  } = useGeoLogsGeoJSON()
  const [popup, setPopup] = useState<PopupInfo | null>(null)
  const accuracy = useLocationAccuracy(popup)
  const [measure, narrow] = useNarrowLayout(600)
  const { muted } = useGeoLogFilters()
  useEffect(() => {
    setPopup(null)
  }, [muted.flag, muted.version])
  const phone = usePhoneLayout()
  const inline = phone || (narrow && !!accuracy.selected)
  const didFitRef = useRef(false)
  // Muting, an empty result and an error unmount the map. It comes back where it was.
  const viewStateRef = useRef<Partial<ViewState>>(INITIAL_VIEW_STATE)

  const fitToBounds = useCallback(() => {
    if (!geojson?.features.length || !mapRef.current) return

    // Single pass: spreading thousands of coordinates into Math.min/max
    // can blow the call stack.
    let minLng = Infinity,
      minLat = Infinity,
      maxLng = -Infinity,
      maxLat = -Infinity
    for (const f of geojson.features) {
      const [lng, lat] = f.geometry.coordinates as [number, number]
      if (lng < minLng) minLng = lng
      if (lng > maxLng) maxLng = lng
      if (lat < minLat) minLat = lat
      if (lat > maxLat) maxLat = lat
    }

    mapRef.current.fitBounds(
      [
        [minLng, minLat],
        [maxLng, maxLat],
      ],
      { padding: 40, maxZoom: 10, duration: 800 },
    )
  }, [geojson])

  // Frame the data once, when the first non-empty result arrives; later
  // filter changes refresh the data in place without yanking the viewport.
  // Runs both on data arrival and on map load, whichever happens last.
  const fitOnce = useCallback(() => {
    if (didFitRef.current || !geojson?.features.length || !mapRef.current) return
    didFitRef.current = true
    fitToBounds()
  }, [geojson, fitToBounds])

  useEffect(() => {
    fitOnce()
  }, [fitOnce])

  const onClick = useCallback(
    (event: MapLayerMouseEvent) => {
      const feature = event.features?.[0]
      if (!feature) {
        setPopup(null)
        return
      }
      const geometry = feature.geometry as Point

      if (feature.properties?.cluster) {
        setPopup(null)
        const clusterId = feature.properties.cluster_id as number
        const source = mapRef.current?.getSource("geo-data") as GeoJSONSource
        source
          ?.getClusterExpansionZoom(clusterId)
          .then((zoom) => {
            mapRef.current?.easeTo({
              center: geometry.coordinates as [number, number],
              zoom,
              duration: 500,
            })
          })
          .catch(() => {
            // Ignore cluster zoom errors
          })
        return
      }

      setPopup(popupForLocation(geojson, feature.properties.id))
    },
    [geojson],
  )

  const count = geojson?.features.length ?? 0
  // An empty placeholder says nothing about the range that is loading.
  const loading = isLoading || !mapReady || (isPlaceholderData && count === 0)
  const state = dataState(loading, isError, count)

  // While loading, empty or in error, match the chart beside the map.
  // Once ready, the map fills the grid row without the panel's padding.
  if (state !== "ready") {
    return (
      <SignalPanel
        title="Spatial preview"
        description="Request locations in the selected range."
        state={state}
        error={error?.message ?? "Failed to load map data."}
        onRetry={() => void refetch()}
        bodyClassName="min-h-[320px]"
      />
    )
  }

  // The provider lets the phone's details card, outside <Map>, hand focus back to the map when it closes.
  return (
    <MapProvider>
      <section
        ref={measure}
        aria-label="Spatial preview"
        className={cn(FRAME_SURFACE, "relative min-h-[320px]")}
      >
        <div
          ref={mapResizeRef}
          className={cn("absolute inset-0 transition-opacity", isPlaceholderData && "opacity-60")}
        >
          <Map
            ref={mapRef}
            trackResize={false}
            workerUrl={MAPLIBRE_WORKER_URL}
            initialViewState={viewStateRef.current}
            onMove={(event) => {
              viewStateRef.current = event.viewState
            }}
            onClick={onClick}
            onLoad={fitOnce}
            onError={onMapError}
            mapStyle={mapStyle}
            transformRequest={transformRequest}
            interactiveLayerIds={TRAFFIC_TARGETS}
            cursor="pointer"
            attributionControl={false}
          >
            <NavigationControl position="top-right" showCompass={false} />
            <MapAttribution />
            {geojson && (
              <TrafficSource
                data={geojson}
                traffic={traffic}
                selectedId={accuracy.selected ? popup?.properties.id : undefined}
              />
            )}
            {accuracy.selected && (
              <AccuracyLayer
                inline={inline}
                accuracy={accuracy}
                color={mapPalette.variables["--status-3xx"]}
              />
            )}
            {popup && !inline && (
              <MapPopup
                accuracy={accuracy}
                key={`${popup.longitude},${popup.latitude}`}
                longitude={popup.longitude}
                latitude={popup.latitude}
                properties={popup.properties}
                markerColor={traffic.pointColor(popup.properties.eventCount)}
                totalEvents={geojson?.stats.events}
                onClose={() => setPopup(null)}
              />
            )}
            {/* On a phone the details sit in a card under this small map, and a ring marks their point. */}
            {popup && phone && !accuracy.selected && (
              <Marker
                longitude={popup.longitude}
                latitude={popup.latitude}
                anchor="center"
                style={{ pointerEvents: "none" }}
              >
                <span
                  aria-hidden
                  className="block size-12 rounded-full border-2 border-primary shadow-[0_0_0_6px] shadow-primary/25"
                />
              </Marker>
            )}
          </Map>
        </div>
        {isError && (
          // Stops short of the zoom buttons.
          <RefreshFailedBanner className="absolute top-3 right-14 left-3 z-10 bg-card" />
        )}
        {mapFailure && <MapStartFailureNotice failure={mapFailure} />}
      </section>
      {popup && inline && (
        <LocationPanel
          accuracy={accuracy}
          key={`${popup.longitude},${popup.latitude}`}
          inline
          longitude={popup.longitude}
          latitude={popup.latitude}
          properties={popup.properties}
          markerColor={traffic.pointColor(popup.properties.eventCount)}
          totalEvents={geojson?.stats.events}
          onClose={() => setPopup(null)}
        />
      )}
    </MapProvider>
  )
}
