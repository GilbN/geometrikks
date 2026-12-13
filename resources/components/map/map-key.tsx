import { ServerPin } from "./server-pin"
import { decisionRings, ringDash } from "./bannedRingImage"
import type { CSSProperties } from "react"
import { cn } from "@/lib/utils"
import { decisionColor, type VisionPalette } from "@/lib/color-vision"
import { MIX_ORDER } from "@/lib/live-traffic/summary"
import { StatusKey } from "@/components/status-marks"
import { useTheme } from "@/components/theme-provider"

export function VolumeKey({ gradient, density }: { gradient: string; density: boolean }) {
  return (
    <div className="flex flex-wrap items-center justify-center gap-1.5 py-1 text-[11px] text-foreground">
      <span className="font-medium">{density ? "Density" : "Event count"}</span> Low
      <span
        aria-hidden
        className="h-2 w-16 rounded-full ring-1 ring-foreground/40"
        style={{ background: `linear-gradient(to right,${gradient})` }}
      />
      High
    </div>
  )
}

export function DecisionRing({ type }: { type: (typeof decisionRings)[number] }) {
  return (
    <svg width="16" height="16" viewBox="0 0 64 64" aria-hidden>
      <circle
        cx={32}
        cy={32}
        r={26}
        fill="none"
        stroke={decisionColor(type)}
        strokeWidth={6}
        strokeDasharray={ringDash.join(" ")}
      />
    </svg>
  )
}

export function LiveKey({ palette }: { palette: VisionPalette }) {
  const { patternStyle, resolvedTheme } = useTheme()
  // A custom ring can change hue between schemes. Outline bright satellite symbols on light panels.
  const satelliteKey = palette.customTheme !== undefined && palette.scheme !== resolvedTheme
  const symbolEdge =
    satelliteKey &&
    "[&>svg]:[filter:drop-shadow(0_0_0.65px_currentColor)_drop-shadow(0_0_0.5px_currentColor)]"
  return (
    <div
      style={satelliteKey ? (palette.variables as CSSProperties) : undefined}
      className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-[11px] text-foreground"
    >
      {MIX_ORDER.map((status) => (
        <span key={status} className={cn("inline-flex items-center gap-1", symbolEdge)}>
          <StatusKey status={status} patternStyle={patternStyle} />
        </span>
      ))}
      <span className="inline-flex items-center gap-1">
        <ServerPin />
        Server
      </span>
      <div className="flex flex-wrap gap-x-1.5 gap-y-1 [&_svg]:size-3.5">
        {decisionRings.map((type) => (
          <span
            key={type}
            className={cn("inline-flex items-center gap-0.5 capitalize", symbolEdge)}
          >
            <DecisionRing type={type} />
            {type === "other" ? "Other decision" : type}
          </span>
        ))}
      </div>
    </div>
  )
}
