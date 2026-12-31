import type { StyleSpecification } from "maplibre-gl"
import { describe, expect, it } from "vite-plus/test"

import { buildSatelliteStyle } from "./satelliteStyle"
import dark from "../../../static/basemaps/dark.json"

const darkStyle = dark as StyleSpecification

describe("buildSatelliteStyle", () => {
  it("keeps the OpenFreeMap borders and labels above the imagery", () => {
    const style = buildSatelliteStyle(darkStyle, "esri-key")
    const ids = style.layers.map((layer) => layer.id)

    expect(ids.slice(0, 2)).toEqual(["background", "satellite"])
    expect(ids).toEqual(
      expect.arrayContaining([
        "boundary_state",
        "boundary_country_z0-4",
        "boundary_country_z5-",
        "place_country_major",
        "place_city",
        "water_name",
        "water_name_sea",
      ]),
    )
    expect(
      style.layers
        .slice(2)
        .every(
          (layer) =>
            "source-layer" in layer &&
            ["place", "water_name", "boundary"].includes(layer["source-layer"] ?? ""),
        ),
    ).toBe(true)
  })

  it("sends the key with every imagery tile and credits Esri", () => {
    const source = buildSatelliteStyle(darkStyle, "a b&c").sources.satellite

    expect(source).toMatchObject({
      type: "raster",
      tiles: [
        "https://ibasemaps-api.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?token=a%20b%26c",
      ],
    })
    expect(source).toHaveProperty("attribution", expect.stringContaining("Powered by"))
  })

  it("keeps the OpenFreeMap sources and glyphs that the labels need", () => {
    const style = buildSatelliteStyle(darkStyle, "k")

    expect(style.sources.openmaptiles).toEqual(darkStyle.sources.openmaptiles)
    expect(style.glyphs).toBe(darkStyle.glyphs)
  })

  it("lightens the borders so they read on imagery", () => {
    const style = buildSatelliteStyle(darkStyle, "k")
    const border = style.layers.find((layer) => layer.id === "boundary_country_z0-4")

    expect(border).toHaveProperty(["paint", "line-color"], "rgba(255, 255, 255, 0.55)")
  })
})
