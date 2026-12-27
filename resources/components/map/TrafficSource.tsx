import { useMemo } from "react"
import type { FeatureCollection, Point } from "geojson"
import { Layer, Source } from "react-map-gl/maplibre"
import type { GeoJSONFeatureCollection, GeoJSONFeatureProperties } from "@/lib/api"
import type { trafficStyles } from "./layers"

export const CLUSTER_MAX_ZOOM = 14
export const CLUSTER_RADIUS = 50
export const TRAFFIC_TARGETS = ["clusters", "unclustered-point", "accuracy-point"]

export function TrafficSource({
  data,
  traffic,
  heatmap = false,
  selectedId,
}: {
  data: GeoJSONFeatureCollection
  traffic: typeof trafficStyles.dark.standard
  heatmap?: boolean
  selectedId?: number
}) {
  // Fitting the radius can group the location with its neighbors. Keep its marker
  // at the center of the circle and its events out of the nearby cluster.
  const { locations, selected } = useMemo(() => {
    const collection = data as FeatureCollection<Point, GeoJSONFeatureProperties>
    const point =
      selectedId === undefined
        ? undefined
        : collection.features.find((feature) => feature.properties.id === selectedId)
    return {
      locations: point
        ? { ...collection, features: collection.features.filter((feature) => feature !== point) }
        : collection,
      selected: point,
    }
  }, [data, selectedId])

  return (
    <>
      {/* MapLibre reads the cluster option only when it creates the source.
          Keep the key stable on refresh so the map updates the data in place. */}
      <Source
        key={heatmap ? "plain" : "clustered"}
        id="geo-data"
        type="geojson"
        data={locations}
        cluster={!heatmap}
        clusterMaxZoom={CLUSTER_MAX_ZOOM}
        clusterRadius={CLUSTER_RADIUS}
        clusterProperties={{ sum_event_count: ["+", ["get", "eventCount"]] }}
      >
        {heatmap ? (
          <Layer {...traffic.heatmap.layer} />
        ) : (
          [
            <Layer key="cluster" {...traffic.clusterLayer} />,
            <Layer key="cluster-count" {...traffic.clusterCountLayer} />,
            <Layer key="unclustered-point" {...traffic.unclusteredPointLayer} />,
            <Layer key="unclustered-point-label" {...traffic.unclusteredPointLabelLayer} />,
          ]
        )}
      </Source>
      {selected && (
        <Source id="accuracy-location" type="geojson" data={selected}>
          <Layer {...traffic.unclusteredPointLayer} id="accuracy-point" />
          <Layer {...traffic.unclusteredPointLabelLayer} id="accuracy-point-label" />
        </Source>
      )}
    </>
  )
}
