/**
 * The desktop live surface: a glass column over the map's left edge carrying
 * the whole live picture. Rate and trend on top, then how the responses split,
 * then where they come from, then the feed with threats on their own lane.
 *
 * It floats rather than docks so the map still runs edge to edge behind it,
 * matching the controls panel and the popups. It grows with the feed up to
 * the map's height minus the attribution pill in the bottom-left corner; the
 * summary stays put and the feed scrolls inside.
 */
import { useState } from "react"
import { X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { MAP_PANEL_WIDTH } from "@/lib/map-initial-view"
import { useLiveWindow } from "@/lib/live-traffic/context"
import { describeDecisions } from "@/lib/live-traffic/summary"
import { LiveSummary } from "./LiveSummary"
import { LiveFeedList, LiveFeedTabs, type FeedLane } from "./LiveFeedList"
import type { LiveRequest } from "@/lib/live-traffic/types"
import { MapOverlay } from "./MapOverlay"

export function LiveRail({
  onSelect,
  onClose,
}: {
  onSelect: (request: LiveRequest) => void
  onClose: () => void
}) {
  const { requests, summary } = useLiveWindow()
  const [lane, setLane] = useState<FeedLane>("all")
  const rows = lane === "threats" ? requests.filter((request) => request.threat) : requests
  const decisions = describeDecisions(summary.decisions)

  return (
    <MapOverlay
      placement="top-left"
      role="complementary"
      aria-label="Live traffic"
      style={{ width: MAP_PANEL_WIDTH }}
      className="max-h-[calc(100%-4.25rem)]"
    >
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        className="absolute top-1 right-1.5"
        onClick={onClose}
        title="Hide live rail"
        aria-label="Hide live rail"
      >
        <X />
      </Button>
      <div className="px-3 pt-3">
        <LiveSummary summary={summary} />
      </div>

      <div className="px-3 pb-2 pt-3">
        <LiveFeedTabs
          lane={lane}
          onLaneChange={setLane}
          total={summary.total}
          threats={summary.threats}
        />
      </div>

      <LiveFeedList rows={rows} lane={lane} onSelect={onSelect} className="min-h-0 flex-1 px-2" />

      {decisions && (
        <div className="border-t px-3 py-1.5 text-[10px] text-foreground">
          {decisions} in this window
        </div>
      )}
    </MapOverlay>
  )
}
