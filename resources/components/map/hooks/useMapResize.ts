import { useCallback, useEffect, useState, type RefObject } from "react"
import type { MapRef } from "react-map-gl/maplibre"
import { observeSettledResize } from "@/lib/layout-transition"

/** Matches MapLibre's internal ResizeObserver throttle interval. */
const MAP_RESIZE_THROTTLE_MS = 50

/**
 * Replaces MapLibre's `trackResize` observer so sidebar width transitions do
 * not reallocate the WebGL framebuffer mid-slide. During a layout transition,
 * the canvas scales on the compositor (ignoring pointer hits while stretched)
 * and DOM overlays (popups and markers) stay hidden so they do not drift off
 * their anchor points; once the transition settles, `resize()` and `redraw()`
 * run together in one queued frame. Outside layout transitions, resizes
 * throttle to 50 ms to match MapLibre's built-in observer.
 */
export function useMapResize(mapRef: RefObject<MapRef | null>) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  const attach = useCallback((node: HTMLDivElement | null) => {
    setContainer(node)
  }, [])

  useEffect(() => {
    if (!container) return

    const canvasSize = (canvas: HTMLCanvasElement | null) => ({
      width: Math.round((canvas ? parseFloat(canvas.style.width) : 0) || container.clientWidth),
      height: Math.round((canvas ? parseFloat(canvas.style.height) : 0) || container.clientHeight),
    })

    const setOverlaysHidden = (hidden: boolean) => {
      for (const overlay of container.querySelectorAll<HTMLElement>(
        ".maplibregl-popup, .maplibregl-marker",
      )) {
        overlay.style.visibility = hidden ? "hidden" : ""
      }
    }

    const clearTransform = () => {
      const canvas = container.querySelector<HTMLCanvasElement>(".maplibregl-canvas")
      if (canvas) {
        canvas.style.transform = ""
        canvas.style.transformOrigin = ""
        canvas.style.pointerEvents = ""
      }
      setOverlaysHidden(false)
    }

    const flushResize = (next: { width: number; height: number }) => {
      const canvas = container.querySelector<HTMLCanvasElement>(".maplibregl-canvas")
      if (canvas) {
        canvas.style.transform = ""
        canvas.style.transformOrigin = ""
        canvas.style.pointerEvents = ""
      }
      const map = mapRef.current?.getMap()
      if (!map || next.width <= 0 || next.height <= 0) {
        setOverlaysHidden(false)
        return
      }
      const current = canvasSize(canvas)
      if (next.width !== current.width || next.height !== current.height) {
        map.resize()
        map.redraw()
      }
      setOverlaysHidden(false)
    }

    const disconnect = observeSettledResize(container, {
      throttleMs: MAP_RESIZE_THROTTLE_MS,
      onTransitionResize: (next) => {
        if (next.width <= 0 || next.height <= 0) return
        const canvas = container.querySelector<HTMLCanvasElement>(".maplibregl-canvas")
        if (!canvas) return
        const base = canvasSize(canvas)
        if (next.width === base.width && next.height === base.height) {
          clearTransform()
          return
        }
        if (base.width > 0 && base.height > 0) {
          const sx = next.width / base.width
          const sy = next.height / base.height
          canvas.style.transformOrigin = "0 0"
          canvas.style.transform = sy === 1 ? `scaleX(${sx})` : `scale(${sx}, ${sy})`
          canvas.style.pointerEvents = "none"
          setOverlaysHidden(true)
        }
      },
      onResize: flushResize,
    })

    return () => {
      disconnect()
      clearTransform()
    }
  }, [container, mapRef])

  return attach
}
