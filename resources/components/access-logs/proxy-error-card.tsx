/**
 * The error line nginx wrote for a docked 4xx or 5xx request, shown
 * above its fields, with links to that line and its problem in Error Logs.
 */
import { useId } from "react"
import { FileText, FileWarning, Layers } from "lucide-react"
import { upstreamLabel } from "@/components/error-logs/columns"
import { LevelBadge, levelCardClass } from "@/components/error-logs/level-badge"
import { linesText } from "@/components/error-logs/line-record"
import { MATCH_CARD, STALE_BUTTON } from "@/components/error-logs/record-styles"
import { Button } from "@/components/ui/button"
import { useErrorLogsStatus } from "@/hooks/use-error-logs-status"
import { useRecordLink } from "@/hooks/use-record-link"
import type { AccessLog } from "@/lib/api"
import {
  errorLineSearch,
  errorProblemSearch,
  shouldFetchErrorMatch,
  visibleErrorMatch,
} from "@/lib/error-log-links"
import { mutedScope, useMutedIpsHidden, useMutedVersion } from "@/lib/muted-ips"
import { useAccessErrorMatch } from "@/lib/queries"
import { cn } from "@/lib/utils"

export function ProxyErrorCard({ entry }: { entry: AccessLog }) {
  const { visible } = useErrorLogsStatus()
  const asks = shouldFetchErrorMatch(entry.statusCode, visible)
  // The count must match the problem dock the link opens, which has no IP filter, so Error
  // Logs applies the shared mute switch.
  const [hidden] = useMutedIpsHidden()
  const { version, count } = useMutedVersion()
  const muted = mutedScope({ switchOn: hidden, version, count, hasIpInclude: false })
  const query = useAccessErrorMatch(asks ? { id: entry.id, at: entry.timestamp } : null, muted)
  const recordLink = useRecordLink()
  const titleId = useId()

  const match = asks ? visibleErrorMatch(query) : null
  if (!match) return null
  // The problem's count belongs to the previous range while the new one loads.
  const stale = query.isPlaceholderData
  const { line } = match

  return (
    <article
      aria-labelledby={titleId}
      className={cn(MATCH_CARD, "mb-3 space-y-2", levelCardClass(match.level))}
    >
      <header className="flex items-center gap-2">
        <FileWarning aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
        <h3 id={titleId} className="min-w-0 flex-1 text-xs text-muted-foreground">
          {match.matchKind === "exact" ? "Proxy error" : "Probable proxy error"}
        </h3>
        <LevelBadge level={match.level} className="shrink-0" />
      </header>
      <div>
        <p className="text-sm break-words">{line.message}</p>
        <p className="mt-0.5 text-xs break-words text-muted-foreground">
          {line.upstream && (
            <>
              Upstream <span className="font-mono">{upstreamLabel(line.upstream)}</span>
              {" · "}
            </>
          )}
          {line.logFormat} error log
          {line.server && (
            <>
              {" on "}
              <span className="font-mono">{line.server}</span>
            </>
          )}
        </p>
      </div>
      <footer className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          className="h-7 text-xs"
          onClick={() => recordLink.openOnRoute("/error-logs", errorLineSearch(line))}
        >
          <FileText data-icon="inline-start" />
          Open error line
        </Button>
        <Button
          variant="outline"
          size="sm"
          className={cn("h-7 text-xs", STALE_BUTTON)}
          aria-disabled={stale || undefined}
          onClick={() =>
            !stale && recordLink.openOnRoute("/error-logs", errorProblemSearch(match.problemKey))
          }
        >
          <Layers data-icon="inline-start" />
          Problem · {linesText(match.problemLines)} in range
        </Button>
      </footer>
    </article>
  )
}
