/**
 * An IP's AbuseIPDB score in the inspector header. The lookup runs when the
 * inspector opens and spends one of the day's checks, at most once per IP
 * every 15 minutes.
 */
import { Loader2 } from "lucide-react"
import { BadgeHint } from "@/components/badge-hint"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { errorDetail } from "@/lib/abuse-report"
import { formatNumber } from "@/lib/api"
import { abuseScoreTone, riskLabels, agoText, type AbuseScoreTone } from "@/lib/abuseipdb"
import type { useAbuseIpdbCheck } from "@/lib/queries"
import { severityChips } from "@/lib/status-badge"
import { cn } from "@/lib/utils"

const TONE_CLASS: Record<AbuseScoreTone, string> = {
  high: cn("border-transparent inset-badge", severityChips.error),
  medium: cn("border-transparent inset-badge", severityChips.warning),
  low: "text-muted-foreground",
}

export function AbuseIpdbBadge({
  check,
  compact = false,
}: {
  check: ReturnType<typeof useAbuseIpdbCheck>
  compact?: boolean
}) {
  const result = check.data

  if (check.isError) {
    return (
      <>
        <Button
          variant="outline"
          size="xs"
          disabled={check.isFetching}
          onClick={() => void check.refetch()}
        >
          Retry AbuseIPDB check
        </Button>
        <span className="text-xs text-red-500">
          {errorDetail(check.error, "The check failed. AbuseIPDB may be unreachable.")}
        </span>
      </>
    )
  }

  if (result) {
    const reports = `${formatNumber(result.totalReports)} ${result.totalReports === 1 ? "report" : "reports"}`
    const tone = abuseScoreTone(result.abuseConfidenceScore)
    const label = [
      riskLabels[tone],
      `AbuseIPDB ${result.abuseConfidenceScore}%`,
      reports,
      result.isTor ? "Tor" : null,
      result.isWhitelisted ? "whitelisted" : null,
    ]
    const full = label.filter(Boolean).join(" · ")
    const title = [
      compact ? full : null,
      `${result.abuseConfidenceScore}% confidence from ${formatNumber(result.numDistinctUsers)} ${result.numDistinctUsers === 1 ? "reporter" : "reporters"}`,
      result.lastReportedAt
        ? `last reported ${agoText(result.lastReportedAt, Date.now())}`
        : "never reported",
      result.usageType,
    ]
    return (
      <BadgeHint hint={title.filter(Boolean).join(" · ")} hover="tooltip">
        <Badge
          variant="outline"
          className={cn(
            "h-auto max-w-full cursor-help whitespace-normal break-words text-left",
            TONE_CLASS[tone],
          )}
        >
          {compact ? `AbuseIPDB ${result.abuseConfidenceScore}%` : full}
        </Badge>
      </BadgeHint>
    )
  }

  return (
    <Badge variant="outline" className="text-muted-foreground">
      <Loader2 aria-hidden className="animate-spin" />
      AbuseIPDB
    </Badge>
  )
}
