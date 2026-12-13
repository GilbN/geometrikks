/**
 * Shared MapLibre layer specifications for the geo maps (full map page and
 * the embedded geo-logs map). All layers read from the "geo-data" source.
 */

import type { ExpressionSpecification, LayerSpecification } from "maplibre-gl"

import type { VisionPalette } from "@/lib/color-vision"
import { COUNT_SHIELD, imageId } from "./bannedRingImage"

const blueRamp = [
  "#c3e7ff",
  "#a6daff",
  "#81c7ff",
  "#5ab0f1",
  "#3993e0",
  "#2076c2",
  "#185799",
  "#0e3e78",
  "#092759",
]

const densityStops = [0.05, 0.15, 0.25, 0.35, 0.45, 0.55, 0.65, 0.8, 1]

function heatmapStyle(colors: string[]) {
  const heatmapLayer: LayerSpecification = {
    id: "geo-heatmap",
    type: "heatmap",
    source: "geo-data",
    maxzoom: 15,
    paint: {
      // Increase weight based on eventCount property - more aggressive curve
      "heatmap-weight": [
        "interpolate",
        ["exponential", 1.5],
        ["get", "eventCount"],
        0,
        0,
        1,
        0.1,
        10,
        0.4,
        100,
        0.7,
        1000,
        1,
      ],
      // Increase intensity as zoom level increases - much stronger at all zoom levels
      "heatmap-intensity": ["interpolate", ["linear"], ["zoom"], 0, 1, 5, 1.5, 9, 2.5, 15, 4],
      "heatmap-color": [
        "interpolate",
        ["linear"],
        ["heatmap-density"],
        0,
        "rgba(0, 0, 0, 0)",
        ...densityStops.flatMap((stop, index) => [stop, colors[index]]),
      ],
      // Radius configuration - much larger radius for better visibility
      "heatmap-radius": [
        "interpolate",
        ["exponential", 1.75],
        ["zoom"],
        0,
        12,
        3,
        20,
        5,
        30,
        8,
        40,
        10,
        50,
        12,
        60,
        15,
        80,
      ],
      // Opacity - keep high visibility, gentle fade at very high zoom
      "heatmap-opacity": ["interpolate", ["linear"], ["zoom"], 0, 0.9, 7, 1, 13, 0.8, 15, 0.6],
    },
  }
  const gradient = densityStops
    .map((stop, index) => `${colors[index]} ${Math.round(stop * 100)}%`)
    .join(",")
  return { layer: heatmapLayer, gradient }
}

const standardHeatmap = heatmapStyle([
  "rgba(65, 105, 225, 0.5)", // Royal blue - starts earlier
  "rgba(0, 191, 255, 0.6)", // Deep sky blue
  "rgba(0, 255, 127, 0.7)", // Spring green
  "rgba(127, 255, 0, 0.75)", // Chartreuse
  "rgba(255, 255, 0, 0.8)", // Yellow
  "rgba(255, 200, 0, 0.85)", // Gold
  "rgba(255, 140, 0, 0.9)", // Dark orange
  "rgba(255, 69, 0, 0.95)", // Orange red
  "rgba(220, 20, 60, 1)", // Crimson
])

const markerHues = [
  "34, 197, 94",
  "132, 204, 22",
  "234, 179, 8",
  "249, 115, 22",
  "239, 68, 68",
  "185, 28, 28",
]

function markerColors(opacity: number[]) {
  return markerHues.map((rgb, index) => `rgba(${rgb}, ${opacity[index]})`)
}

const standardStroke = markerColors([0.9, 0.9, 0.9, 0.9, 0.95, 1])
const standardClusters = markerColors([0.4, 0.4, 0.45, 0.45, 0.5, 0.55])
const standardPoints = markerColors([0.35, 0.35, 0.4, 0.4, 0.45, 0.5])

const pointStops = [1, 10, 50, 100, 500, 1000]

function blueMarkers(blues: string[]) {
  return [blues[0], blues[2], blues[4], blues[5], blues[7], blues[8]]
}

// MapLibre interpolates between stops. Rounding to a stop would give the popup a different hue.
function pointColor(count: number, colors: string[]) {
  const upper = pointStops.findIndex((stop) => count <= stop)
  if (upper < 0) return colors[colors.length - 1]
  if (upper === 0 || count === pointStops[upper]) return colors[upper]
  const lower = upper - 1
  const weight = (count - pointStops[lower]) / (pointStops[upper] - pointStops[lower])
  return `color-mix(in srgb, ${colors[lower]}, ${colors[upper]} ${weight * 100}%)`
}

function markerPaint(count: "sum_event_count" | "eventCount", blues?: string[]) {
  const cluster = count === "sum_event_count"
  const stops = cluster ? [1, 50, 200, 500, 1000, 5000] : pointStops
  function scale(colors: string[]): ExpressionSpecification {
    return [
      "interpolate",
      ["linear"],
      ["get", count],
      ...stops.flatMap((stop, index) => [stop, colors[index]]),
    ]
  }
  const fill = blues ? blueMarkers(blues) : cluster ? standardClusters : standardPoints
  return {
    "circle-color": scale(fill),
    "circle-stroke-width": 3,
    "circle-stroke-color": blues ? blues[7] : scale(standardStroke),
  }
}

function trafficLayers(blues?: string[]) {
  const pointHues = blues ? blueMarkers(blues) : markerHues.map((rgb) => `rgb(${rgb})`)
  const countPaint = {
    "text-color": "#ffffff",
    "text-halo-color": "#081526",
    "text-halo-width": blues ? 1.75 : 0,
  }

  const clusterLayer: LayerSpecification = {
    id: "clusters",
    type: "circle",
    source: "geo-data",
    filter: ["has", "point_count"],
    paint: {
      // Size based on point count
      "circle-radius": ["step", ["get", "point_count"], 15, 10, 18, 50, 22, 100, 26, 500, 32],
      ...markerPaint("sum_event_count", blues),
    },
  }

  // Cluster count label - shows sum of event_count with K/M abbreviation
  const clusterCountLayer: LayerSpecification = {
    id: "cluster-count",
    type: "symbol",
    source: "geo-data",
    filter: ["has", "point_count"],
    layout: {
      "text-field": [
        "case",
        [">=", ["get", "sum_event_count"], 1000000],
        ["concat", ["to-string", ["floor", ["/", ["get", "sum_event_count"], 1000000]]], "M+"],
        [">=", ["get", "sum_event_count"], 1000],
        ["concat", ["to-string", ["floor", ["/", ["get", "sum_event_count"], 1000]]], "K+"],
        ["to-string", ["get", "sum_event_count"]],
      ],
      "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
      "text-size": 12,
      "text-allow-overlap": true,
    },
    paint: countPaint,
  }

  const unclusteredPointLayer: LayerSpecification = {
    id: "unclustered-point",
    type: "circle",
    source: "geo-data",
    filter: ["!", ["has", "point_count"]],
    paint: {
      // Size based on eventCount
      "circle-radius": [
        "interpolate",
        ["linear"],
        ["get", "eventCount"],
        1,
        6,
        10,
        8,
        100,
        12,
        1000,
        16,
      ],
      ...markerPaint("eventCount", blues),
    },
  }

  // Unclustered point label - shows eventCount with K/M abbreviation
  const unclusteredPointLabelLayer: LayerSpecification = {
    id: "unclustered-point-label",
    type: "symbol",
    source: "geo-data",
    filter: ["!", ["has", "point_count"]],
    layout: {
      "text-field": [
        "case",
        [">=", ["get", "eventCount"], 1000000],
        ["concat", ["to-string", ["floor", ["/", ["get", "eventCount"], 1000000]]], "M+"],
        [">=", ["get", "eventCount"], 1000],
        ["concat", ["to-string", ["floor", ["/", ["get", "eventCount"], 1000]]], "K+"],
        ["to-string", ["get", "eventCount"]],
      ],
      "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
      "text-size": 10,
      "text-allow-overlap": true,
    },
    paint: countPaint,
  }

  return {
    heatmap: blues ? heatmapStyle(blues) : standardHeatmap,
    pointColor: (count: number) => pointColor(count, pointHues),
    countGradient: (blues ?? standardStroke).join(","),
    clusterLayer,
    clusterCountLayer,
    unclusteredPointLayer,
    unclusteredPointLabelLayer,
  }
}

const standard = trafficLayers()
export const trafficStyles = {
  light: { standard, colorblind: trafficLayers(blueRamp) },
  dark: { standard, colorblind: trafficLayers([...blueRamp].reverse()) },
}

// Banned IPs layer. The "banned-data" source holds one feature per coordinate
// group with its distinct IP count; clusters sum ipCount, so one label layer
// serves points and clusters alike.
export function bannedCountLayer(palette: VisionPalette): LayerSpecification {
  return {
    id: "banned-count",
    type: "symbol",
    source: "banned-data",
    layout: {
      "icon-image": imageId(COUNT_SHIELD, palette),
      "icon-size": [
        "step",
        ["get", "ipCount"],
        1,
        10,
        1.2,
        100,
        1.45,
        1000,
        1.8,
        10000,
        2.1,
        100000,
        2.4,
        1000000,
        2.7,
      ],
      "icon-allow-overlap": true,
      "text-field": ["to-string", ["get", "ipCount"]],
      "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
      "text-size": 12,
      "text-offset": [0, -0.08],
      "text-allow-overlap": true,
    },
    paint: {
      "text-color": "#ffffff",
    },
  }
}
