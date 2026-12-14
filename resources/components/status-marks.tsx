import { useId } from "react"
import { Ban, Shield, ShieldQuestionMark } from "lucide-react"
import {
  decisionColor,
  statusColor,
  httpMarks,
  type Mark,
  type MarkPattern,
  type MarkShape,
} from "@/lib/color-vision"
import type { PatternStyle } from "@/lib/theme"
import type { MixSlice } from "@/lib/live-traffic/summary"

export function DecisionIcon({ type, className }: { type: string; className?: string }) {
  const Icon = type === "ban" ? Ban : type === "captcha" ? ShieldQuestionMark : Shield
  return <Icon aria-hidden className={className} color={decisionColor(type)} />
}

export function SymbolMark({
  shape = "circle",
  color,
  x,
  y,
  r,
}: {
  shape?: MarkShape
  color: string
  x: number
  y: number
  r: number
}) {
  if (shape === "circle" || shape === "ring")
    return (
      <circle
        cx={x}
        cy={y}
        r={r}
        fill={shape === "ring" ? "none" : color}
        stroke={shape === "ring" ? color : undefined}
        strokeWidth={1.5}
      />
    )
  if (shape === "square")
    return <rect x={x - r} y={y - r} width={r * 2} height={r * 2} rx={1} fill={color} />
  const path =
    shape === "diamond"
      ? `M${x} ${y - r}l${r} ${r} -${r} ${r} -${r} -${r}Z`
      : `M${x} ${y - r}l${r} ${r * 1.9}h${-2 * r}Z`
  return <path d={path} fill={color} />
}

export function Pattern({
  id,
  pattern,
  color,
}: {
  id: string
  pattern: MarkPattern
  color: string
}) {
  const paths = {
    solid: "",
    rising: "M-1 1L1 -1M0 6L6 0M5 7L7 5",
    falling: "M-1 5L1 7M0 0L6 6M5 -1L7 1",
    horizontal: "M0 3H6",
    vertical: "M3 0V6",
    dots: "",
    hollow: "",
    cross: "M0 0L6 6M0 6L6 0",
  }
  return (
    <pattern id={id} patternUnits="userSpaceOnUse" width={6} height={6}>
      <rect width={6} height={6} fill={color} />
      <g stroke="var(--mark-contrast)" strokeWidth={1.35}>
        {pattern === "dots" || pattern === "hollow" ? (
          <circle
            cx={3}
            cy={3}
            r={pattern === "dots" ? 1 : 1.65}
            fill={pattern === "dots" ? "var(--mark-contrast)" : "none"}
          />
        ) : (
          <path d={paths[pattern]} />
        )}
      </g>
    </pattern>
  )
}

export function MarkKey({
  color,
  mark,
  line = false,
}: {
  color: string
  mark?: Mark
  line?: boolean
}) {
  const id = useId()
  if (line)
    return (
      <svg aria-hidden width="26" height="12" className="shrink-0">
        <path
          d="M0 6H26"
          stroke={color}
          strokeWidth="2.5"
          strokeDasharray={mark?.dash?.join(" ")}
        />
      </svg>
    )
  const patterned = mark && mark.shape !== "ring" && mark.pattern !== "solid"
  return (
    <svg aria-hidden width="14" height="14" viewBox="0 0 14 14" className="shrink-0">
      {patterned && (
        <defs>
          <Pattern id={id} color={color} pattern={mark.pattern} />
        </defs>
      )}
      <SymbolMark
        shape={mark?.shape ?? (mark ? "square" : "circle")}
        color={patterned ? `url(#${id})` : color}
        x={7}
        y={7}
        r={mark?.shape === "ring" ? 5.5 : mark ? 6.6 : 4}
      />
    </svg>
  )
}

export function StatusKey({
  status,
  patternStyle,
}: {
  status: MixSlice["status"]
  patternStyle: PatternStyle
}) {
  return (
    <>
      <MarkKey color={statusColor(status)} mark={httpMarks[patternStyle].byStatus[status]} />
      {status === "unknown" ? "No status" : status === "other" ? "Other" : status}
    </>
  )
}

export function StatusBar({
  mix,
  patternStyle,
  className = "flex h-2 overflow-hidden rounded-full",
}: {
  mix: MixSlice[]
  patternStyle: PatternStyle
  className?: string
}) {
  const statusMarks = httpMarks[patternStyle].byStatus
  const prefix = useId()
  return (
    <div className={className}>
      {mix.map(({ status, share }) => (
        <svg key={status} aria-hidden width={`${share * 100}%`} height="100%">
          <defs>
            <Pattern
              id={prefix + status}
              color={statusColor(status)}
              pattern={statusMarks[status].pattern}
            />
          </defs>
          <rect width="100%" height="100%" fill={`url(#${prefix + status})`} />
        </svg>
      ))}
    </div>
  )
}

export function StatusSplit({
  mix,
  patternStyle,
}: {
  mix: MixSlice[]
  patternStyle: PatternStyle
}) {
  return (
    <div aria-label="Status split" className="space-y-1.5">
      <StatusBar mix={mix} patternStyle={patternStyle} />
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] tabular-nums text-foreground">
        {mix.map(({ status, share, count }) => (
          <span key={status} className="inline-flex items-center gap-1">
            <StatusKey status={status} patternStyle={patternStyle} />
            <b>{count.toLocaleString()}</b> {Math.round(share * 100)}%
          </span>
        ))}
      </div>
    </div>
  )
}
