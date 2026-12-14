import { exclusiveLogEnd } from "@/lib/request-investigation"
import { Clock3, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import type { CustomTimeRange } from "@/lib/api"
import { useTimeFormat } from "@/lib/table-view"
import { timeRangeSpan } from "@/lib/time-range-label"

const dates = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  year: "numeric",
})

function coversLocalDay(start: Date, interval: CustomTimeRange) {
  const midnight = new Date(start)
  if (midnight.setHours(0, 0, 0, 0) !== start.getTime() || /\.\d*[1-9]/.test(interval.from))
    return false
  midnight.setDate(midnight.getDate() + 1)
  return midnight.toISOString() === interval.to
}

export function LogWindowChip({ window, clear }: { window?: CustomTimeRange; clear: () => void }) {
  const [timeFormat] = useTimeFormat()
  if (!window) return null
  const interval = { from: window.from, to: exclusiveLogEnd(window.to) }
  const start = new Date(interval.from)
  const end = new Date(interval.to)
  const label = dates.formatRange(start, end)
  let compact = label
  if (start.toDateString() === end.toDateString()) {
    compact = timeRangeSpan("custom", interval, Date.now(), timeFormat)
  } else if (coversLocalDay(start, interval)) {
    compact = start.toLocaleDateString(undefined, {
      day: "numeric",
      month: "short",
      year: "numeric",
    })
  }
  return (
    <div>
      <Button
        variant="outline"
        size="sm"
        aria-label={`Clear time filter ${label}`}
        className="h-auto min-h-8 max-w-full whitespace-normal text-left tabular-nums phone:min-h-11 phone:px-2"
        onClick={clear}
      >
        <Clock3 aria-hidden className="max-[360px]:hidden" />
        <span className="phone:hidden">{label}</span>
        <span className="hidden phone:block">{compact}</span>
        <X aria-hidden />
      </Button>
    </div>
  )
}
