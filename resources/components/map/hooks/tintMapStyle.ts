import type { ExpressionSpecification, LayerSpecification, StyleSpecification } from "maplibre-gl"
import type { MapColors } from "@/themes/basemap"

const fillRoles = new Map<string, keyof MapColors>([
  ["water", "water"],
  ["landcover_glacier", "ice"],
  ["landcover_ice_shelf", "ice"],
  ["landcover_wood", "wood"],
  ["park", "park"],
  ["landuse_residential", "residential"],
  ["building", "residential"],
  ["road_area_pier", "land"],
])

function tintLayer(layer: LayerSpecification, colors: MapColors): LayerSpecification {
  if (layer.type === "background") {
    return { ...layer, paint: { ...layer.paint, "background-color": colors.land } }
  }
  if (layer.type === "fill") {
    const role = fillRoles.get(layer.id)
    if (role) return { ...layer, paint: { ...layer.paint, "fill-color": colors[role] } }
  }
  if (layer.type === "line") {
    if (layer.id === "road_pier")
      return { ...layer, paint: { ...layer.paint, "line-color": colors.land } }
    if (layer.id === "waterway") {
      const color: string | ExpressionSpecification = Array.isArray(layer.paint?.["line-color"])
        ? ["interpolate", ["linear"], ["zoom"], 7, colors.water, 13, colors.border]
        : colors.water
      return { ...layer, paint: { ...layer.paint, "line-color": color } }
    }
    if (layer["source-layer"] === "boundary") {
      const paint = { ...layer.paint, "line-color": colors.border }
      if (layer.id === "boundary_state") paint["line-opacity"] = 0.55
      return { ...layer, paint }
    }
  }
  if (layer.type === "symbol") {
    const source = layer["source-layer"]
    if (source === "place") {
      const paint = { ...layer.paint, "text-halo-color": colors.land }
      if (layer.id.includes("country")) paint["text-color"] = colors.label
      return { ...layer, paint }
    }
    if (source === "water_name" || source === "waterway") {
      return {
        ...layer,
        paint: {
          ...layer.paint,
          "text-color": colors.label,
          "text-halo-color": source === "waterway" ? colors.land : colors.water,
        },
      }
    }
  }
  return layer
}

export function tintMapStyle(style: StyleSpecification, colors: MapColors): StyleSpecification {
  return { ...style, layers: style.layers.map((layer) => tintLayer(layer, colors)) }
}
