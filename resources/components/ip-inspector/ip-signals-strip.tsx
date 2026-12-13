import { Badge } from "@/components/ui/badge"
import { BadgeHint } from "@/components/badge-hint"
import { severityChips } from "@/lib/status-badge"
import { cn } from "@/lib/utils"
import { SIGNAL_DESCRIPTIONS, type Signal, type SignalTone } from "./signals"

const TONE: Record<SignalTone, string> = {
  red: cn("border-transparent inset-badge", severityChips.error),
  amber: cn("border-transparent inset-badge", severityChips.warning),
  gray: "border-border bg-muted text-muted-foreground",
}

/** Renders nothing when no rule fired; a quiet IP has no strip. */
export function IpSignalsStrip({ signals }: { signals: Signal[] }) {
  if (signals.length === 0) return null
  return (
    <div className="flex flex-wrap gap-1.5" aria-label="Signals">
      {signals.map((s) => (
        <BadgeHint key={s.key} hint={SIGNAL_DESCRIPTIONS[s.key]} hover="tooltip">
          <Badge
            variant="outline"
            className={cn(
              "h-auto max-w-full cursor-help text-left font-medium whitespace-normal",
              TONE[s.tone],
            )}
          >
            {s.tone === "red" ? "High · " : s.tone === "amber" ? "Warning · " : ""}
            {s.label}
          </Badge>
        </BadgeHint>
      ))}
    </div>
  )
}
