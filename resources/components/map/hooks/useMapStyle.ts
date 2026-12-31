/**
 * Wait for the saved map style on first load. A later switch must leave
 * the map mounted so the camera and selection survive.
 */

import { keepPreviousData, useQuery } from "@tanstack/react-query"
import type { StyleSpecification } from "maplibre-gl"
import { useMemo, useState } from "react"

import type { ResolvedTheme } from "@/lib/theme"
import { mapColors } from "@/themes/basemap"
import { visionPalette } from "@/lib/color-vision"
import { useTheme } from "@/components/theme-provider"
import { useRuntimeSettings } from "@/lib/queries"

import { trafficStyles } from "../layers"
import { tintMapStyle } from "./tintMapStyle"
import { buildSatelliteStyle } from "./satelliteStyle"

const MAP_STYLES = {
  dark: "/static/basemaps/dark.json",
  light: "/static/basemaps/positron.json",
} as const

function useBaseStyle(scheme: ResolvedTheme, enabled: boolean) {
  return useQuery({
    queryKey: ["map-style", scheme],
    queryFn: async () => {
      const response = await fetch(MAP_STYLES[scheme])
      if (!response.ok) throw new Error(`Map style request failed with ${response.status}`)
      return { scheme, style: (await response.json()) as StyleSpecification }
    },
    enabled,
    placeholderData: keepPreviousData,
    staleTime: Number.POSITIVE_INFINITY,
  })
}

export function useMapStyle({ satellite = false }: { satellite?: boolean } = {}) {
  // resolvedTheme, not theme: "system" has to land on whichever mode the
  // rest of the page is showing, and it changes live with the OS setting.
  const { resolvedTheme, colorVision, paletteTheme, tintMaps, lightTheme, darkTheme } = useTheme()
  const { data: runtimeSettings, isPending } = useRuntimeSettings()
  const esriApiKey = runtimeSettings?.map.esriApiKey

  const showSatellite = satellite && Boolean(esriApiKey)
  const dark = useBaseStyle("dark", showSatellite)
  const darkStyle = dark.data?.style
  const satelliteStyle = useMemo(
    () =>
      showSatellite && darkStyle && esriApiKey
        ? buildSatelliteStyle(darkStyle, esriApiKey)
        : undefined,
    [showSatellite, darkStyle, esriApiKey],
  )

  // Keep the street style ready for the switch back from Satellite.
  const { data: base, isPending: streetPending } = useBaseStyle(resolvedTheme, tintMaps)
  const streetTheme = base?.scheme === "light" ? lightTheme : darkTheme
  const tintedStyle = useMemo(
    () =>
      tintMaps && base ? tintMapStyle(base.style, mapColors[streetTheme][base.scheme]) : undefined,
    [tintMaps, base, streetTheme],
  )

  const [ready, setReady] = useState(false)
  const waiting =
    (satellite && isPending) || (showSatellite && dark.isPending) || (tintMaps && streetPending)
  if (!ready && !waiting) setReady(true)

  const mapScheme = satelliteStyle ? "dark" : resolvedTheme
  return {
    mapPalette: visionPalette(colorVision, paletteTheme, mapScheme),
    mapStyle: satelliteStyle ?? tintedStyle ?? MAP_STYLES[resolvedTheme],
    traffic: trafficStyles[mapScheme][colorVision],
    satelliteActive: Boolean(satelliteStyle),
    satelliteAvailable: Boolean(esriApiKey),
    satelliteFailed: showSatellite && dark.isError,
    ready,
  }
}
