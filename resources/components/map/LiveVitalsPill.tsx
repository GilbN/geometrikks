/**
 * The phone's live surface, and the only way into the feed sheet there.
 *
 * It answers two questions at a glance and nothing else: is traffic flowing,
 * and is anything attacking right now. Everything finer grained (error rate,
 * response mix, origins) lives one tap away in the sheet, where there is room
 * to read it.
 */
import { ChevronUp, ShieldAlert } from "lucide-react"
import { useLiveFeedState, useLiveVitals } from "@/lib/live-traffic/context"
import { formatNumber } from "@/lib/api"
import { severityChips } from "@/lib/status-badge"
import { cn } from "@/lib/utils"
import { Sparkline } from "@/components/sparkline"

export function LiveVitalsPill({ onOpenFeed }: { onOpenFeed: () => void }) {
  const vitals = useLiveVitals()
  const feedState = useLiveFeedState()
  const disconnected = feedState !== "connected"
  const underAttack = vitals.threatCount > 0

  return (
    <button
      type="button"
      onClick={onOpenFeed}
      aria-label={
        disconnected
          ? feedState === "paused"
            ? "Live feed paused by the server. Open the live request feed"
            : "Live feed reconnecting. Open the live request feed"
          : `${vitals.rpm} requests per minute, ${vitals.threatCount} threats. Open the live request feed`
      }
      // A grid, so the column with the unit and sparkline adds nothing to the
      // pill's minimum width. The row cuts the range label only once both are gone.
      style={
        disconnected
          ? undefined
          : {
              gridTemplateColumns: `auto auto minmax(0, max-content)${underAttack ? " auto" : ""} auto`,
            }
      }
      className={cn(
        "pointer-events-auto min-h-9 items-center overflow-hidden rounded-full border pl-3 pr-2 pointer-coarse:min-h-11",
        // Margins, not a gap: a collapsed column would still take a gap on each side.
        disconnected ? "flex gap-2" : "grid grid-flow-col [&>*+*:not([data-rate-extras])]:ml-2",
        // A neutral press, not the cyan accent: unpaired with its foreground
        // token the accent flashes brighter than anything else on the map.
        "bg-floating text-xs backdrop-blur transition-colors active:bg-foreground/10",
        // A threat is the one thing worth changing the pill's own colour for.
        underAttack
          ? "border-(--data-error)/60"
          : disconnected
            ? "border-border"
            : "border-primary/35",
      )}
    >
      <span
        className={cn(
          "h-1.5 w-1.5 shrink-0 rounded-full",
          disconnected ? "bg-muted-foreground" : "bg-primary animate-pulse",
        )}
      />

      {disconnected ? (
        <span className="truncate text-muted-foreground">
          {feedState === "paused" ? "Live feed paused" : "Reconnecting"}
        </span>
      ) : (
        <>
          <span className="shrink-0 text-sm font-semibold leading-none tabular-nums">
            {formatNumber(vitals.rpm)}
          </span>

          {/* On a narrow row these wrap onto a clipped second line, last one
              first, so the sparkline goes before the unit and the rate stays whole. */}
          <span
            data-rate-extras=""
            className="flex h-3.5 min-w-0 flex-wrap content-start items-center gap-x-2 overflow-hidden"
          >
            <span className="ml-1 text-[10px] leading-3.5 text-muted-foreground">/min</span>
            {/* Ambient rhythm: the shape says "busy" or "quiet" faster than the
                number changing does. */}
            <Sparkline values={vitals.sparkline} className="block h-3.5 w-10" />
          </span>

          {underAttack && (
            <span
              className={cn(
                "flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5",
                severityChips.error,
              )}
            >
              <ShieldAlert className="h-3 w-3" aria-hidden />
              <span className="text-[10px] font-semibold tabular-nums">
                {formatNumber(vitals.threatCount)}
              </span>
            </span>
          )}
        </>
      )}

      <ChevronUp className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
    </button>
  )
}
