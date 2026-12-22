/**
 * Animated live network routes.
 *
 * Each geo event becomes a great-circle route from the request origin to its
 * server's resolved location (falling back to the instance default). A single
 * GeoJSON source and rAF loop drive every layer so concurrent traffic
 * remains inexpensive for MapLibre to render.
 */
import { useCallback, useEffect, useRef, useMemo } from "react"
import { Layer, Source, useMap } from "react-map-gl/maplibre"
import type { GeoJSONSource } from "maplibre-gl"
import type { LiveRequest } from "@/lib/live-traffic/types"
import { useLiveTrafficStore } from "@/lib/live-traffic/context"
import type { VisionPalette } from "@/lib/color-vision"
import {
  liveLayers,
  createTransmission,
  routeLane,
  buildFrame,
  emptyFeatureCollection,
  MAX_ACTIVE_TRANSMISSIONS,
  ARRIVAL_LINGER_MS,
  FRAME_INTERVAL_MS,
  SOURCE_ID,
  type Coordinate,
  type Transmission,
} from "./live-pulses"

export function LivePulses({
  enabled,
  mapPalette,
  resolveDestination,
}: {
  enabled: boolean
  mapPalette: VisionPalette
  /** Per-request server location lookup; a request whose server resolves to null never flies. */
  resolveDestination: (server: string | null) => Coordinate | null
}) {
  const { current: map } = useMap()
  const store = useLiveTrafficStore()
  const transmissions = useRef<Transmission[]>([])
  // A lane can have one packet in flight and one coalesced follow-up. Keeping
  // the newest request for that follow-up makes heavy traffic read as ongoing
  // activity without cutting off an already-visible packet.
  const queuedRequests = useRef<Map<string, LiveRequest>>(new Map())
  const raf = useRef<number>(0)
  const prefersReducedMotion = useRef(false)
  // Whether the source already holds an empty frame, so an idle map can skip
  // pushing another one.
  const sourceIsEmpty = useRef(true)

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)")
    const update = () => {
      prefersReducedMotion.current = media.matches
    }
    update()
    media.addEventListener("change", update)
    return () => media.removeEventListener("change", update)
  }, [])

  const layers = useMemo(() => liveLayers(mapPalette), [mapPalette])

  const enqueueRequests = useCallback(
    (requests: readonly LiveRequest[]) => {
      const now = performance.now()
      for (const request of requests) {
        const destination = resolveDestination(request.server)
        if (!destination || !request.coordinates) continue
        const lane = routeLane(request.coordinates)

        const laneIsActive = transmissions.current.some(
          (activeTransmission) => activeTransmission.lane === lane,
        )

        if (laneIsActive || transmissions.current.length >= MAX_ACTIVE_TRANSMISSIONS) {
          queuedRequests.current.set(lane, request)
        } else {
          const transmission = createTransmission(
            request,
            destination,
            now,
            prefersReducedMotion.current,
          )
          if (transmission) transmissions.current.push(transmission)
        }
      }
    },
    [resolveDestination],
  )

  useEffect(() => {
    if (!enabled) return
    return store.onRequests((requests) => enqueueRequests(requests))
  }, [enabled, enqueueRequests, store])

  // The resolver changes when the server locations change (rare); every
  // in-flight route was built against the old locations, so start clean.
  useEffect(() => {
    transmissions.current = []
    queuedRequests.current.clear()
  }, [resolveDestination])

  useEffect(() => {
    if (!enabled) {
      transmissions.current = []
      queuedRequests.current.clear()
      return
    }
    sourceIsEmpty.current = true
    let lastFrame = -Infinity
    const tick = (now: number) => {
      raf.current = requestAnimationFrame(tick)
      const elapsed = now - lastFrame
      if (elapsed < FRAME_INTERVAL_MS) return
      // Preserve the remainder to avoid dropping to 20 Hz when a 60 Hz
      // frame arrives just before the next 30 Hz deadline.
      lastFrame = Number.isFinite(lastFrame) ? now - (elapsed % FRAME_INTERVAL_MS) : now
      transmissions.current = transmissions.current.filter(
        ({ born, duration }) => now - born < duration + ARRIVAL_LINGER_MS,
      )

      // Start queued activity only after the prior packet and its arrival
      // effect have completed. This guarantees that a long route reaches the
      // destination instead of being displaced by newer events in its lane.
      for (const [lane, request] of queuedRequests.current) {
        if (transmissions.current.length >= MAX_ACTIVE_TRANSMISSIONS) break
        if (transmissions.current.some((transmission) => transmission.lane === lane)) continue

        const destination = resolveDestination(request.server)
        if (!destination) {
          queuedRequests.current.delete(lane)
          continue
        }
        const transmission = createTransmission(
          request,
          destination,
          now,
          prefersReducedMotion.current,
        )
        if (transmission) transmissions.current.push(transmission)
        queuedRequests.current.delete(lane)
      }
      // An idle map has nothing new to say; skip pushing a frame identical to
      // the empty one the source already holds.
      const idle = transmissions.current.length === 0
      if (!idle || !sourceIsEmpty.current) {
        const source = map?.getSource(SOURCE_ID) as GeoJSONSource | undefined
        void source?.setData(buildFrame(transmissions.current, now))
        sourceIsEmpty.current = idle
      }
    }
    raf.current = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf.current)
  }, [enabled, map, resolveDestination])

  if (!enabled) return null

  return (
    <Source id={SOURCE_ID} type="geojson" data={emptyFeatureCollection()}>
      {layers.map((layer) => (
        <Layer key={layer.id} {...layer} />
      ))}
    </Source>
  )
}
