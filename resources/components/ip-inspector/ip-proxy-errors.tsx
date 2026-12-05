/**
 * What the error log says about the inspected address: its top problems in
 * the range, each opening Error Logs with that problem docked, and a link to
 * all its lines. Shown even when the address has no access log requests.
 */
import { FileWarning } from "lucide-react"
import type { IpProfileResponse } from "@/generated/api/types.gen"
import { LevelBadge } from "@/components/error-logs/level-badge"
import { linesText } from "@/components/error-logs/line-record"
import { FOCUS_RING } from "@/components/error-logs/record-styles"
import { SignatureText } from "@/components/error-logs/signature-text"
import { useRecordLink } from "@/hooks/use-record-link"
import { formatNumber } from "@/lib/api"
import { errorLinesSearch, errorProblemSearch } from "@/lib/error-log-links"
import { cn } from "@/lib/utils"

export function IpProxyErrors({ ip, profile }: { ip: string; profile: IpProfileResponse }) {
  const recordLink = useRecordLink()
  if (profile.totalErrorLines === 0) return null
  const total = linesText(profile.totalErrorLines)
  return (
    <section className="space-y-1">
      <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        Proxy errors
        <span className="font-normal tracking-normal normal-case"> · {total} in the error log</span>
      </h3>
      <ul className="-mx-1 space-y-0.5">
        {profile.proxyErrors.map((problem) => {
          const [host, ...otherHosts] = problem.hosts
          return (
            <li key={problem.key}>
              <button
                type="button"
                title={[problem.signature, ...problem.hosts].join("\n")}
                onClick={() =>
                  recordLink.openOnRoute("/error-logs", errorProblemSearch(problem.key, ip))
                }
                className={cn(
                  "flex w-full min-w-0 items-center gap-2 rounded-sm px-1 py-1 text-left text-xs transition-colors hover:bg-muted/40 pointer-coarse:min-h-10 pointer-coarse:py-2 phone:items-baseline",
                  FOCUS_RING,
                )}
              >
                <LevelBadge level={problem.level} className="shrink-0" />
                <SignatureText
                  signature={problem.signature}
                  className="min-w-0 flex-1 truncate phone:break-words phone:whitespace-normal"
                />
                {host && (
                  <span className="max-w-[40%] shrink-0 truncate font-mono text-muted-foreground">
                    {host}
                    {otherHosts.length > 0 && ` +${otherHosts.length}`}
                  </span>
                )}
                <span className="min-w-[3ch] shrink-0 text-right tabular-nums">
                  {formatNumber(problem.lines)}
                  <span className="sr-only"> {problem.lines === 1 ? "line" : "lines"}</span>
                </span>
              </button>
            </li>
          )
        })}
      </ul>
      <button
        type="button"
        onClick={() => recordLink.openOnRoute("/error-logs", errorLinesSearch({ ip }))}
        className={cn(
          "inline-flex min-h-6 items-center gap-1.5 rounded-sm text-xs text-primary underline-offset-4 hover:underline pointer-coarse:min-h-10",
          FOCUS_RING,
        )}
      >
        <FileWarning aria-hidden="true" className="size-3.5 shrink-0" />
        Show {total} in Error Logs
      </button>
    </section>
  )
}
