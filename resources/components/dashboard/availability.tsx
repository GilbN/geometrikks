import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react"
import { Check, ChevronDown, Clock3, CloudOff, RefreshCw } from "lucide-react"
import type { ThreatIntelligenceResponse, TopAsnsResponse } from "@/generated/api/types.gen"
import { Button } from "@/components/ui/button"
import { formatTableTime, useTimeFormat } from "@/lib/table-view"
import { cn } from "@/lib/utils"

const sources = {
  totals: ["Traffic", "Could not update traffic totals", "Request totals"],
  access: ["Traffic", "Traffic trend unavailable", "Traffic trend"],
  previous: ["Traffic", "Comparison unavailable", "Previous period"],
  geo: ["Traffic", "Geo trends unavailable"],
  malformed: ["Traffic", "Malformed request trend unavailable"],
  origins: ["Traffic origins", "Could not update traffic origins", "Map points and country totals"],
  networks: ["Network statistics", "Could not update network statistics"],
  logStatus: ["Error Logs", "Could not check for new problems", "New problem check"],
  problems: ["Error Logs", "New problems unavailable", "New problem check"],
  crowdsec: ["CrowdSec", "Could not check CrowdSec"],
  stats: ["CrowdSec", "Decisions unavailable"],
  decisions: ["CrowdSec", "Local decisions unavailable"],
  alerts: ["CrowdSec", "Alerts unavailable"],
  about: ["Threat intelligence", "Could not check Spamhaus DROP"],
  blacklist: ["Threat intelligence", "Could not check the AbuseIPDB blacklist"],
  threats: ["Threat intelligence", "Could not update threat intelligence"],
} as const

type Failure = {
  source: keyof typeof sources
  saved?: boolean
  retry: (options: { cancelRefetch: boolean }) => Promise<{ isSuccess: boolean }>
}

type Reading<T> = { scope: string; data?: T; at: number; stale: boolean }

// Only the active tab runs its queries. Keep the last reading until the range changes.
export function useReadingState<T>(range: string) {
  const [saved, setSaved] = useState<{ range: string; reading?: Reading<T> }>({ range })
  if (saved.range !== range) setSaved({ range })
  const save = useCallback((reading: Reading<T>) => setSaved({ range, reading }), [range])
  return { last: saved.reading, save }
}

const AvailabilityContext = createContext<{
  networks: ReturnType<typeof useReadingState<TopAsnsResponse>>
  threats: ReturnType<typeof useReadingState<ThreatIntelligenceResponse>>
  report: (failure: Failure) => () => void
  grouped: boolean
  busy: boolean
  retryAll: () => void
} | null>(null)

export function usePanelReadings() {
  return useContext(AvailabilityContext)!
}

// A manual refresh changes the query key. Keep the reading and its timestamp together.
export function useSavedReading<T>(
  scope: string,
  query: {
    data: T | undefined
    dataUpdatedAt: number
    isSuccess: boolean
    isError: boolean
  },
  { last, save }: ReturnType<typeof useReadingState<T>>,
) {
  const previous = last?.scope === scope ? last : undefined
  const data = query.data ?? previous?.data
  const at = query.data !== undefined ? query.dataUpdatedAt : (previous?.at ?? 0)
  const stale = query.isError || (!query.isSuccess && !!previous?.stale)
  useLayoutEffect(() => {
    if (previous?.data !== data || previous?.at !== at || previous?.stale !== stale) {
      save({ scope, data, at, stale })
    }
  }, [previous, save, scope, data, at, stale])
  return { data, at, stale }
}

export function SnapshotTime({ at, label = "As of" }: { at: number; label?: string }) {
  const [format] = useTimeFormat()
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-amber-800 dark:text-amber-300">
      <Clock3 aria-hidden className="size-3.5 shrink-0" />
      {label} {formatTableTime(at, format)}
    </span>
  )
}

// The control can disappear on recovery or move between its panel and the shared notice.
function keepRetryFocus(node: HTMLElement | null) {
  if (!node) return
  return () => {
    if (!node.contains(document.activeElement)) return
    queueMicrotask(() => {
      if (document.activeElement === document.body) {
        const next =
          document.querySelector<HTMLElement>(".overview [data-overview-retry]") ??
          document.querySelector<HTMLElement>('#overview-views [aria-selected="true"]')
        next?.focus({ preventScroll: true })
      }
    })
  }
}

export function ReadError({ source, saved, retry, quiet = false }: Failure & { quiet?: boolean }) {
  const { report, grouped, busy, retryAll } = useContext(AvailabilityContext)!
  useLayoutEffect(() => report({ source, saved, retry }), [report, source, saved, retry])
  const [, title] = sources[source]
  if (grouped) return quiet ? null : <p className="text-xs text-muted-foreground">{title}</p>
  return (
    <div
      ref={keepRetryFocus}
      className="flex flex-wrap items-center gap-x-3 text-xs text-amber-800 dark:text-amber-300"
    >
      {title}
      <button
        aria-label={"Retry " + title}
        className="tap-area inline-flex items-center gap-1 py-1 font-medium hover:underline phone:min-h-11"
        aria-disabled={busy}
        data-overview-retry
        onClick={busy ? undefined : retryAll}
      >
        <RefreshCw aria-hidden className={cn("size-3", busy && "motion-safe:animate-spin")} />
        {busy ? "Retrying…" : "Retry"}
      </button>
    </div>
  )
}

const list = new Intl.ListFormat("en")

function caption(failures: Failure[]) {
  const areas = new Set(failures.map(({ source }) => sources[source][0]))
  const problems = areas.delete("Error Logs")
  const names = Array.from(areas)
  const parts = []
  if (failures.some(({ saved }) => saved)) {
    const earlier = new Set(
      failures.filter(({ saved }) => saved).map(({ source }) => sources[source][0]),
    )
    const missing = new Set(
      failures
        .filter(({ saved, source }) => !saved && areas.has(sources[source][0]))
        .map(({ source }) => sources[source][0]),
    )
    if (names.some((name) => earlier.has(name) && missing.has(name))) {
      parts.push("Some readings in " + list.format(names) + " are out of date or missing.")
    } else {
      parts.push("Showing earlier readings for " + list.format(earlier) + ".")
      if (missing.size) parts.push("Some readings are missing from " + list.format(missing) + ".")
    }
  } else if (
    failures.some(({ source }) => source === "totals") &&
    failures.some(({ source }) => source === "access") &&
    names.every((name) => name === "Traffic" || name === "Traffic origins")
  ) {
    parts.push(
      areas.size === 2 ? "Traffic and locations are unavailable." : "Traffic is unavailable.",
    )
  } else {
    parts.push("Some readings are missing from " + list.format(names) + ".")
  }
  if (problems) parts.push("We couldn’t check for new problems.")
  return parts.join(" ")
}

type Attempt = { scope: string; failures: Failure[]; complete: boolean }

export function Availability({
  range,
  scope,
  children,
  metrics,
}: {
  metrics: boolean
  range: string
  scope: string
  children: ReactNode
}) {
  const networks = useReadingState<TopAsnsResponse>(range)
  const threats = useReadingState<ThreatIntelligenceResponse>(range)
  const [failures, setFailures] = useState<Failure[]>([])
  const [attempt, setAttempt] = useState<Attempt>()
  const report = useCallback((failure: Failure) => {
    setFailures((previous) => [...previous, failure])
    return () => setFailures((previous) => previous.filter((active) => active !== failure))
  }, [])
  if (attempt && attempt.scope !== scope) setAttempt(undefined)
  useEffect(() => {
    if (!attempt?.complete) return
    const timer = setTimeout(() => setAttempt(undefined), 3500)
    return () => clearTimeout(timer)
  }, [attempt])
  async function retryAll() {
    const batch = { scope, failures, complete: false }
    setAttempt(batch)
    const results = await Promise.allSettled(
      failures.map(({ retry }) => retry({ cancelRefetch: false })),
    )
    // A status retry can enable another read. Its outcome is still unknown.
    const confirmed =
      results.every((result) => result.status === "fulfilled" && result.value.isSuccess) &&
      !failures.some(({ source }) =>
        ["logStatus", "crowdsec", "about", "blacklist"].includes(source),
      )
    setAttempt((active) =>
      active !== batch ? active : confirmed ? { ...batch, complete: true } : undefined,
    )
  }
  const busy = attempt !== undefined && !attempt.complete
  const grouped = (busy && attempt.failures.length > 1) || failures.length > 1
  const displayed = busy && attempt.failures.length > 1 ? attempt.failures : failures
  const updated = attempt?.complete && !failures.length
  const heading = displayed.some(({ saved }) => saved)
    ? "Some data is out of date"
    : "Some data couldn’t load"
  const explanation = grouped ? caption(displayed) : ""
  return (
    <AvailabilityContext.Provider value={{ networks, threats, report, grouped, busy, retryAll }}>
      <span role="status" className="sr-only">
        {busy
          ? "Retrying…"
          : updated
            ? "Overview updated."
            : grouped
              ? heading + ". " + explanation
              : failures.length
                ? sources[failures[0].source][1]
                : ""}
      </span>
      {grouped && (
        <Notice
          metrics={metrics}
          heading={heading}
          explanation={explanation}
          failures={displayed}
          busy={busy}
          retry={retryAll}
        />
      )}
      {updated && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-600/30 bg-emerald-500/5 px-4 py-3 text-sm font-medium">
          <Check className="size-4 text-emerald-600 dark:text-emerald-400" /> Overview updated
        </div>
      )}
      {children}
    </AvailabilityContext.Provider>
  )
}

function Notice({
  failures,
  retry,
  busy,
  metrics,
  heading,
  explanation,
}: {
  heading: string
  explanation: string
  metrics: boolean
  failures: Failure[]
  retry: () => void
  busy: boolean
}) {
  const [open, setOpen] = useState(false)
  const details = useId()
  const saved = failures.some((failure) => failure.saved)
  const Icon = saved ? Clock3 : CloudOff
  const rows = new Map<string, string[]>()
  for (const { source } of failures) {
    const [area, message, detail] = sources[source]
    rows.set(area, [...(rows.get(area) ?? []), detail ?? message])
  }
  return (
    <section
      ref={keepRetryFocus}
      aria-label="Overview availability"
      className="grid grid-cols-[auto_1fr_auto] items-center gap-3 rounded-xl border border-amber-600/30 bg-amber-500/5 p-4 text-sm @max-[655px]:grid-cols-[auto_1fr] @max-[655px]:items-start phone:p-3.5"
    >
      <span className="grid size-10 place-items-center rounded-full bg-amber-500/10 text-amber-800 dark:text-amber-300 phone:size-8 max-[360px]:hidden">
        <Icon aria-hidden className="size-5" />
      </span>
      <div className="max-[360px]:col-span-full">
        <strong className="font-semibold tracking-tight">{heading}</strong>
        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{explanation}</p>
      </div>
      <div className="flex items-center justify-between gap-3 @max-[655px]:col-span-full">
        <button
          className="tap-area flex items-center gap-1 text-[13px] font-medium hover:underline phone:min-h-11"
          aria-expanded={open}
          aria-controls={details}
          onClick={() => setOpen(!open)}
        >
          Details <ChevronDown aria-hidden className={cn("size-4", open && "rotate-180")} />
        </button>
        <Button
          variant="outline"
          size="sm"
          className="phone:h-11"
          data-overview-retry
          aria-disabled={busy}
          onClick={busy ? undefined : retry}
        >
          <RefreshCw aria-hidden className={busy ? "motion-safe:animate-spin" : undefined} />
          {busy ? "Retrying…" : "Retry all"}
        </Button>
      </div>
      <dl
        id={details}
        hidden={!open}
        className="col-span-full space-y-2 border-t border-amber-600/20 pt-3 text-xs"
      >
        {Array.from(rows).map(([name, reads]) => (
          <div key={name} className="grid gap-1 sm:grid-cols-[9rem_1fr]">
            <dt className="font-medium">{name}</dt>
            <dd className="text-muted-foreground">{reads.join(" · ")}</dd>
          </div>
        ))}
        {failures.some(({ source }) => source === "totals") && !metrics && (
          <div className="grid gap-1 sm:grid-cols-[9rem_1fr]">
            <dt className="font-medium">Service health</dt>
            <dd className="text-muted-foreground">
              Error rates and response times use traffic totals.
            </dd>
          </div>
        )}
      </dl>
    </section>
  )
}

export function MissingTraffic() {
  return (
    <div className="pulse-missing relative isolate flex min-h-48 flex-1 flex-col items-center justify-center gap-1 pb-3 text-center phone:min-h-36">
      <svg
        aria-hidden
        viewBox="0 0 128 66"
        className="mb-1 w-32 text-muted-foreground"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path
          d="M4 40h15l11-19 14 31 9-18M75 34l8-19 15 32 8-13h18"
          stroke="currentColor"
          opacity=".72"
          strokeWidth="2"
        />
        <path
          d="M69 20 57 48M76 20 64 48"
          className="stroke-amber-700 dark:stroke-amber-300"
          strokeWidth="2.4"
        />
        <circle cx="4" cy="40" r="2.7" fill="currentColor" />
        <circle cx="124" cy="34" r="2.7" fill="currentColor" />
      </svg>
      <strong className="text-[15px] font-semibold tracking-tight">Traffic data unavailable</strong>
      <p className="text-xs text-muted-foreground">No saved snapshot for this time range.</p>
    </div>
  )
}
