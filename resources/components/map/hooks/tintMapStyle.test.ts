import type { StyleSpecification } from "maplibre-gl"
import { describe, expect, it } from "vite-plus/test"
import { mapColors } from "@/themes/basemap"
import dark from "../../../static/basemaps/dark.json"
import light from "../../../static/basemaps/positron.json"
import { tintMapStyle } from "./tintMapStyle"

describe("tintMapStyle", () => {
  for (const scheme of ["light", "dark"] as const) {
    it(`keeps ice slightly lighter than land in every ${scheme} theme`, () => {
      for (const palette of Object.values(mapColors)) {
        const { ice, land } = palette[scheme]
        for (const start of [1, 3, 5]) {
          const difference =
            parseInt(ice.slice(start, start + 2), 16) - parseInt(land.slice(start, start + 2), 16)
          expect(difference).toBeGreaterThan(0)
          expect(difference).toBeLessThanOrEqual(12)
        }
      }
    })

    it(`tints the ${scheme} basemap without changing cached layers or border patterns`, () => {
      const style = { dark, light }[scheme] as StyleSpecification
      const original = structuredClone(style)
      const colors = mapColors.forge[scheme]
      const tinted = tintMapStyle(style, colors)
      const layer = (id: string) => tinted.layers.find((layer) => layer.id === id)
      expect(layer("background")?.paint).toMatchObject({ "background-color": colors.land })
      const fills = {
        water: colors.water,
        landcover_glacier: colors.ice,
        landcover_ice_shelf: colors.ice,
        landcover_wood: colors.wood,
        park: colors.park,
        landuse_residential: colors.residential,
        building: colors.residential,
        road_area_pier: colors.land,
      }
      for (const [id, color] of Object.entries(fills)) {
        const source = original.layers.find((layer) => layer.id === id)
        expect(layer(id)).toEqual({ ...source, paint: { ...source?.paint, "fill-color": color } })
      }
      expect(layer("park")).toMatchObject({ "source-layer": "park" })
      const ids = tinted.layers.map((layer) => layer.id)
      expect(ids.indexOf("park")).toBeLessThan(ids.indexOf("water"))
      expect(layer("aeroway-area")).toEqual(
        original.layers.find((layer) => layer.id === "aeroway-area"),
      )
      if (scheme === "dark") {
        expect(layer("boundary_state")?.paint).toMatchObject({
          "line-color": colors.border,
          "line-opacity": 0.55,
          "line-dasharray": [2, 2],
        })
      } else {
        expect(layer("waterway_line_label")?.paint).toMatchObject({
          "text-color": colors.label,
          "text-halo-color": colors.land,
        })
      }
      const border = scheme === "dark" ? "boundary_country_z5-" : "boundary_disputed"
      const source = original.layers.find((layer) => layer.id === border)
      expect(layer(border)?.paint).toEqual({ ...source?.paint, "line-color": colors.border })
      expect(style).toEqual(original)
    })
  }
})
