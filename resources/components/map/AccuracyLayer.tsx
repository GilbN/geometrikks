import { useEffect, useLayoutEffect, useMemo, useRef } from "react"
import { Layer, Marker, Source, useMap } from "react-map-gl/maplibre"
import { X } from "lucide-react"
import { accuracyCircle, radiusLabel } from "@/lib/geo-accuracy"
import { MAP_PANEL_WIDTH } from "@/lib/map-initial-view"
import type { Box } from "@/lib/phone-map-geometry"
import { rangeChipBottom, safeAreaInsets } from "./phone-map-actions"
import type { LocationAccuracy } from "./hooks/useLocationAccuracy"

export function AccuracyLayer({
  accuracy,
  color,
  cancelFocus,
  railVisible = false,
  dockRight = 0,
  dockBelow = false,
  standalonePadding,
  belowControls = false,
  inline = false,
}: {
  accuracy: LocationAccuracy
  color: string
  cancelFocus?: () => void
  railVisible?: boolean
  dockRight?: number
  dockBelow?: boolean
  standalonePadding?: (container: HTMLElement) => Box
  belowControls?: boolean
  inline?: boolean
}) {
  const { current } = useMap()
  const { selection, selected, clear, camera } = accuracy
  const { target } = selection
  const lng = target?.longitude ?? 0
  const lat = target?.latitude ?? 0
  const km = selected?.maxAccuracyRadiusKm ?? 0
  const label = selected && radiusLabel(selected)
  const circle = useMemo(() => accuracyCircle([lng, lat], km), [lng, lat, km])
  const chip = useRef<HTMLButtonElement>(null)
  const address = useRef<HTMLSpanElement>(null)
  const hasRow = accuracy.query.data?.topIps.some(accuracy.active) ?? false

  const waitingForRows = accuracy.query.isLoading
  useLayoutEffect(() => {
    const map = current?.getMap()
    const button = chip.current
    const ip = address.current
    if (!map || !button || !ip || !target) return
    const container = map.getContainer()
    const host = container.closest("[data-geo-map]") ?? container
    // A preview can mount before its IP rows arrive. Keep a user's pan across layout changes and retries.
    if (camera.current?.selection !== selection) {
      camera.current = { selection, userMoved: false, lastFit: "" }
    }
    const viewState = camera.current
    const onMoveStart = (event: { originalEvent?: unknown }) => {
      if (event.originalEvent) viewState.userMoved = true
    }
    let position: (() => void) | undefined
    const onMove = () => position?.()
    const fit = () => {
      const panel = host.querySelector<HTMLElement>("[data-accuracy-panel]")
      const { clientWidth: width, clientHeight: height } = container
      const beside = panel && !dockBelow && panel.offsetWidth < width * 0.75
      const remaining = standalonePadding?.(container)
      const right = beside
        ? width - panel.offsetLeft + 16
        : Math.max(18, dockRight, remaining?.right ?? 0)
      const bottom = panel && !beside ? height - panel.offsetTop + 12 : (remaining?.bottom ?? 30)
      const left = Math.max(
        railVisible ? MAP_PANEL_WIDTH + 32 : 20,
        remaining?.left ?? 0,
        safeAreaInsets().left + 8,
      )
      const top = inline
        ? 16
        : Math.max(remaining?.top ?? 0, belowControls ? rangeChipBottom() + 8 : 20)
      const padding = { left, top, right, bottom }
      const view = JSON.stringify([width, height, padding])
      if (!viewState.userMoved && viewState.lastFit !== view) {
        viewState.lastFit = view
        cancelFocus?.()
        map.stop()
        if (circle && top + bottom < height && left + right < width) {
          map.fitBounds(circle.bounds, { padding, duration: 0 })
        } else {
          map.jumpTo({ center: [lng, lat], zoom: 2 })
        }
      }

      // Measure once per layout. A pan only needs to project the line and move the label.
      const available = Math.max(90, width - right - left)
      button.style.maxWidth = `${available}px`
      ip.hidden = false
      if (hasRow && ip.scrollWidth > ip.clientWidth) ip.hidden = true
      const labelWidth = button.offsetWidth
      const labelHeight = button.offsetHeight
      const controls = inline
        ? container
            .querySelector(".maplibregl-ctrl-top-right .maplibregl-ctrl-group")
            ?.getBoundingClientRect()
        : undefined
      const mapRect = container.getBoundingClientRect()
      position = () => {
        // Project the copy of the radius nearest the camera across the date line.
        const wrap = 360 * Math.round((map.getCenter().lng - lng) / 360)
        const origin = map.project([lng + wrap, lat])
        const end = circle ? map.project([circle.east[0] + wrap, circle.east[1]]) : origin
        const midX = (origin.x + end.x) / 2
        const midY = (origin.y + end.y) / 2
        // Keep the label beside the 48px marker when it fits. Otherwise lift it above the ring.
        const lastLeft = width - right - labelWidth
        const alongside = midX >= origin.x && origin.x + 30 <= lastLeft
        const firstLeft = alongside ? Math.max(left, origin.x + 30) : left
        const x = Math.max(firstLeft, Math.min(midX - labelWidth / 2, lastLeft))
        const overlaps = x < origin.x + 30 && x + labelWidth > origin.x - 30
        const base =
          overlaps && midY - 5 - labelHeight < origin.y + 32
            ? Math.min(midY - 5, origin.y - 32)
            : midY - 5
        const y = Math.max(top, Math.min(base, height - bottom) - labelHeight)
        const labelLeft =
          controls && y < controls.bottom - mapRect.top + 6
            ? Math.max(left, Math.min(x, controls.left - mapRect.left - labelWidth - 6))
            : x
        button.style.transform = `translate(${Math.round(labelLeft)}px, ${Math.round(y)}px)`
      }
      position()
      button.style.visibility = "visible"
    }
    // The phone panel is outside the map portal. Measure it after both layouts commit.
    const frame = requestAnimationFrame(() => {
      fit()
      // The inline detail panel can scroll the small Geo Logs map off screen.
      if (inline) container.scrollIntoView({ block: "center" })
    })
    map.on("movestart", onMoveStart)
    map.on("move", onMove)
    map.on("resize", fit)

    return () => {
      cancelAnimationFrame(frame)
      map.off("movestart", onMoveStart)
      map.off("move", onMove)
      map.off("resize", fit)
    }
    // A poll can change the panel height and radius. Only the map size or layout warrants another fit.
  }, [
    current,
    camera,
    selection,
    cancelFocus,
    railVisible,
    circle,
    hasRow,
    target,
    dockRight,
    dockBelow,
    standalonePadding,
    belowControls,
    label,
    inline,
    waitingForRows,
  ])

  useEffect(() => {
    if (target?.properties) return
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) clear()
    }
    window.addEventListener("keydown", escape)
    return () => window.removeEventListener("keydown", escape)
  }, [clear, target])

  if (!selected || !target) return null
  const beforeId = current?.getMap().getLayer("clusters") ? "clusters" : undefined
  return (
    <>
      {circle && (
        <>
          <Source id="accuracy-area" type="geojson" data={circle.area}>
            <Layer
              id="accuracy-fill"
              type="fill"
              beforeId={beforeId}
              paint={{ "fill-color": color, "fill-opacity": 0.14 }}
            />
            <Layer
              id="accuracy-edge"
              type="line"
              beforeId={beforeId}
              paint={{ "line-color": color, "line-width": 2 }}
            />
          </Source>
          <Source
            id="accuracy-spoke"
            type="geojson"
            data={{
              type: "Feature",
              properties: {},
              geometry: { type: "LineString", coordinates: [[lng, lat], circle.east] },
            }}
          >
            <Layer
              id="accuracy-line"
              type="line"
              beforeId={beforeId}
              paint={{ "line-color": color, "line-width": 2, "line-dasharray": [2, 2] }}
            />
          </Source>
        </>
      )}
      <Marker longitude={lng} latitude={lat} style={{ pointerEvents: "none" }}>
        <span className="block size-12 rounded-full border-2 border-primary bg-primary/10 shadow-[0_0_0_5px] shadow-primary/20" />
      </Marker>
      <button
        type="button"
        ref={chip}
        onClick={clear}
        aria-label={`Clear accuracy radius for ${selected.ipAddress}, ${label}`}
        className="invisible absolute left-0 top-0 z-10 flex w-max items-center gap-1.5 rounded-full border border-primary/50 bg-floating px-2 py-1.5 text-xs font-medium text-primary shadow-lg hover:bg-background phone:min-h-10 phone:gap-1 phone:text-[11px]"
      >
        <span
          ref={address}
          className="truncate border-r border-primary/30 pr-1.5 font-mono text-[11px] text-foreground"
        >
          {selected.ipAddress}
        </span>
        <span className="shrink-0 whitespace-nowrap font-semibold tabular-nums">
          {circle && typeof selection.choice === "string" ? `${km} km` : label}
        </span>
        <X className="size-3.5 shrink-0" />
      </button>
    </>
  )
}
