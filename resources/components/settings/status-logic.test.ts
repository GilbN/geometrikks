import { describe, expect, it } from "vite-plus/test"
import type { HealthIngestionStatus, HealthResponse, OidcStatus } from "@/lib/api"
import type {
  CrowdSecStatusResponse,
  HypertableStatsView,
  LogFileView,
  SchedulerJobView,
  ServerLocationsResponse,
} from "@/generated/api/types.gen"
import type { LogRecord } from "@/lib/logstream"
import {
  accessLogFiles,
  accessLogUnavailableLabel,
  errorSourceLabel,
  errorSourceSkippedText,
  errorSourceTone,
  errorTotalsParts,
  advisoryCards,
  agentMoreProblemsText,
  authState,
  compressionSummary,
  crowdsecState,
  databaseState,
  filterErrorRecords,
  fileHealthLabelMatches,
  formatApproxRows,
  formatRejectionText,
  formatSize,
  formatUptime,
  geoipState,
  ingestionCounts,
  ingestionState,
  lastEventState,
  liveFeedState,
  loginMethodBadges,
  oidcState,
  overallState,
  rejectedSourceFor,
  relativeTime,
  schedulerJobState,
  sidebarIngestionVariant,
  sidebarStatusTooltip,
  sourceRejectionText,
  fileRowState,
  lokiRowState,
  attentionParts,
  serverLocationRows,
  schedulerSummary,
  statusProblems,
  verdictTitle,
  ageLabel,
  clockOrDate,
  compressionRatio,
  boardObserve,
  boardOrder,
  boardSetAll,
  boardToggle,
  boardVerdict,
  initialBoard,
  type BoardSignal,
  EMPTY_BOARD,
  locationsFact,
  locationsSource,
  nextSchedulerJob,
  sourcesPhrase,
  unavailableSourceCount,
  unavailableSourcesWord,
  untilLabel,
  sinceLabel,
} from "./status-logic"

function makeHealth(overrides: Partial<HealthResponse> = {}): HealthResponse {
  return {
    status: "healthy",
    startedAt: "2026-07-31T07:00:00+00:00",
    ingestion: {
      running: true,
      parsedLines: 10,
      pendingRecords: 0,
      missingFiles: [],
      lastRecordAt: "2026-07-31T09:59:00+00:00",
    },
    database: { reachable: true },
    geoip: {
      available: true,
      dbBuildDate: "2026-07-28T00:00:00+00:00",
      asnAvailable: true,
      asnDbBuildDate: "2026-07-28T00:00:00+00:00",
    },
    crowdsec: { enabled: true, lapiReachable: true },
    timestamp: "2026-07-31T10:00:00+00:00",
    ...overrides,
  }
}

const NOW = Date.parse("2026-07-31T10:00:00+00:00")

describe("overallState", () => {
  it("is red Unreachable when the health request itself fails", () => {
    expect(overallState(undefined, true)).toMatchObject({ tone: "red", label: "Unreachable" })
  })
  it("is muted while loading", () => {
    expect(overallState(undefined, false).tone).toBe("muted")
  })
  it("maps healthy to emerald and degraded to amber", () => {
    expect(overallState(makeHealth(), false)).toMatchObject({ tone: "emerald", label: "Healthy" })
    expect(overallState(makeHealth({ status: "degraded" }), false)).toMatchObject({
      tone: "amber",
      label: "Degraded",
    })
  })
  it("is amber Attention when healthy but advisories or agents need attention", () => {
    const withAdvisories = makeHealth({
      advisories: [
        { id: "a", severity: "warning", summary: "a" },
        { id: "b", severity: "critical", summary: "b" },
      ],
    })
    expect(overallState(withAdvisories, false)).toEqual({
      tone: "amber",
      label: "Attention",
      detail: "2 advisories need attention.",
    })
    expect(overallState(withAdvisories, false, 1)).toEqual({
      tone: "amber",
      label: "Attention",
      detail: "2 advisories need attention. 1 agent needs attention.",
    })
    expect(overallState(makeHealth(), false, 2)).toMatchObject({
      label: "Attention",
      detail: "2 agents need attention.",
    })
  })
  it("keeps Degraded ahead of Attention", () => {
    const degraded = makeHealth({
      status: "degraded",
      advisories: [{ id: "a", severity: "warning", summary: "a" }],
    })
    expect(overallState(degraded, false, 1)).toMatchObject({ label: "Degraded" })
  })
})

describe("ingestionState", () => {
  it("is emerald Running when ingestion runs", () => {
    expect(ingestionState(makeHealth(), false)).toMatchObject({ tone: "emerald", label: "Running" })
  })
  it("is amber Not running with a hint when stopped", () => {
    const state = ingestionState(
      makeHealth({
        ingestion: {
          running: false,
          parsedLines: 0,
          pendingRecords: 0,
          missingFiles: [],
          lastRecordAt: null,
        },
      }),
      false,
    )
    expect(state.tone).toBe("amber")
    expect(state.label).toBe("Not running")
    expect(state.detail).toBeTruthy()
  })
  it("is amber when a configured log file is missing", () => {
    const state = ingestionState(
      makeHealth({
        ingestion: {
          running: true,
          parsedLines: 10,
          pendingRecords: 0,
          missingFiles: ["nginx_logs/access.log"],
          lastRecordAt: null,
        },
      }),
      false,
    )
    expect(state.tone).toBe("amber")
    expect(state.label).toBe("Running, log file missing")
    expect(state.detail).toBe(
      "A configured log file is missing. Ingestion is waiting for it to appear.",
    )
  })
  it("keeps the log file wording when every unavailable source is a missing file", () => {
    const state = ingestionState(
      makeHealth({
        ingestion: {
          running: true,
          parsedLines: 10,
          pendingRecords: 0,
          missingFiles: ["nginx_logs/access.log"],
          unavailableSources: [{ kind: "file", label: "nginx_logs/access.log", reason: "missing" }],
          lastRecordAt: null,
        },
      }),
      false,
    )
    expect(state.label).toBe("Running, log file missing")
  })
  it("says the log file cannot be read when every unavailable source is an unreadable file", () => {
    const state = ingestionState(
      makeHealth({
        ingestion: {
          running: true,
          parsedLines: 10,
          pendingRecords: 0,
          missingFiles: ["/var/log/caddy/access.log"],
          unavailableSources: [
            { kind: "file", label: "/var/log/caddy/access.log", reason: "unreadable" },
          ],
          lastRecordAt: null,
        },
      }),
      false,
    )
    expect(state.tone).toBe("amber")
    expect(state.label).toBe("Running, log file not readable")
    expect(state.detail).toBe(
      "GeoMetrikks cannot read a configured log file. Check its permissions and those of its directory. Ingestion resumes once it can.",
    )
  })
  it("names a log source when an unavailable source is not a missing file", () => {
    const state = ingestionState(
      makeHealth({
        ingestion: {
          running: true,
          parsedLines: 10,
          pendingRecords: 0,
          missingFiles: ["loki#0"],
          unavailableSources: [{ kind: "loki", label: "loki#0", reason: "unreachable" }],
          lastRecordAt: null,
        },
      }),
      false,
    )
    expect(state.tone).toBe("amber")
    expect(state.label).toBe("Running, log source unavailable")
    expect(state.detail).toBe(
      "A configured log source is unavailable. Ingestion is waiting for it to come back.",
    )
  })
  it("says Loki rejected the query when a loki source reports rejected", () => {
    const state = ingestionState(
      makeHealth({
        ingestion: {
          running: true,
          parsedLines: 10,
          pendingRecords: 0,
          missingFiles: ["loki:1"],
          unavailableSources: [{ kind: "loki", label: "loki:1", reason: "rejected" }],
          lastRecordAt: null,
        },
      }),
      false,
    )
    expect(state.tone).toBe("amber")
    expect(state.label).toBe("Running, Loki rejected the query")
    expect(state.detail).toBe(
      "Check LOKI_QUERIES and the credentials. Ingestion retries every poll.",
    )
  })
  it("lets a rejected loki source win over a missing file", () => {
    const state = ingestionState(
      makeHealth({
        ingestion: {
          running: true,
          parsedLines: 10,
          pendingRecords: 0,
          missingFiles: ["/var/log/access/access.log", "loki:1"],
          unavailableSources: [
            { kind: "file", label: "/var/log/access/access.log", reason: "missing" },
            { kind: "loki", label: "loki:1", reason: "rejected" },
          ],
          lastRecordAt: null,
        },
      }),
      false,
    )
    expect(state.label).toBe("Running, Loki rejected the query")
  })
  it("keeps the generic wording for an unreachable loki source", () => {
    const state = ingestionState(
      makeHealth({
        ingestion: {
          running: true,
          parsedLines: 10,
          pendingRecords: 0,
          missingFiles: ["loki:1"],
          unavailableSources: [{ kind: "loki", label: "loki:1", reason: "unreachable" }],
          lastRecordAt: null,
        },
      }),
      false,
    )
    expect(state.label).toBe("Running, log source unavailable")
  })
  it("is running when no source is unavailable", () => {
    const state = ingestionState(
      makeHealth({
        ingestion: {
          running: true,
          parsedLines: 10,
          pendingRecords: 0,
          missingFiles: [],
          unavailableSources: [],
          lastRecordAt: null,
        },
      }),
      false,
    )
    expect(state.label).toBe("Running")
  })
  it("is muted when health failed or is loading", () => {
    expect(ingestionState(undefined, true).tone).toBe("muted")
    expect(ingestionState(undefined, false).tone).toBe("muted")
  })
  it("is muted Disabled when the parser is configured off", () => {
    const state = ingestionState(
      makeHealth({
        ingestion: {
          running: false,
          parsedLines: 0,
          pendingRecords: 0,
          missingFiles: [],
          lastRecordAt: null,
          status: "disabled",
        },
      }),
      false,
    )
    expect(state.tone).toBe("muted")
    expect(state.label).toBe("Disabled")
    expect(state.detail).toContain("LOGPARSER_ENABLED")
  })
})

describe("sidebarIngestionVariant", () => {
  const disabledIngestion: HealthIngestionStatus = {
    running: false,
    parsedLines: 0,
    pendingRecords: 0,
    missingFiles: [],
    lastRecordAt: null,
    status: "disabled",
  }
  it("is offline when the health probe errors", () => {
    expect(sidebarIngestionVariant(undefined, true)).toBe("offline")
  })
  it("is degraded when overall status is degraded", () => {
    expect(sidebarIngestionVariant(makeHealth({ status: "degraded" }), false)).toBe("degraded")
  })
  it("is disabled when the parser is configured off", () => {
    expect(sidebarIngestionVariant(makeHealth({ ingestion: disabledIngestion }), false)).toBe(
      "disabled",
    )
  })
  it("is running when ingestion runs", () => {
    expect(sidebarIngestionVariant(makeHealth(), false)).toBe("running")
  })
  it("is inactive while health is still loading", () => {
    expect(sidebarIngestionVariant(undefined, false)).toBe("inactive")
  })

  it("is attention when healthy but an advisory is open", () => {
    const health = makeHealth({
      ingestion: disabledIngestion,
      advisories: [{ id: "x", severity: "warning", summary: "x" }],
    })
    expect(sidebarIngestionVariant(health, false)).toBe("attention")
  })

  it("degraded still wins over attention", () => {
    const health = makeHealth({
      status: "degraded",
      advisories: [{ id: "x", severity: "critical", summary: "x" }],
    })
    expect(sidebarIngestionVariant(health, false)).toBe("degraded")
  })

  it("is attention when only an agent needs attention", () => {
    expect(sidebarIngestionVariant(makeHealth(), false, 1)).toBe("attention")
  })

  it("keeps the head's own states ahead of agent problems", () => {
    expect(sidebarIngestionVariant(makeHealth({ status: "degraded" }), false, 2)).toBe("degraded")
    expect(sidebarIngestionVariant(undefined, true, 2)).toBe("offline")
    expect(sidebarIngestionVariant(undefined, false, 2)).toBe("inactive")
  })

  it("is attention over the configured-off state when an agent needs attention", () => {
    expect(sidebarIngestionVariant(makeHealth({ ingestion: disabledIngestion }), false, 1)).toBe(
      "attention",
    )
  })

  it("stays running without agent problems", () => {
    expect(sidebarIngestionVariant(makeHealth(), false)).toBe("running")
    expect(sidebarIngestionVariant(makeHealth(), false, 0)).toBe("running")
  })

  it("uses agentIngestion on a disabled head without overriding degraded or attention", () => {
    const disabled = makeHealth({ ingestion: disabledIngestion })
    expect(sidebarIngestionVariant(disabled, false, 0, { agentIngestion: "running" })).toBe(
      "running",
    )
    expect(sidebarIngestionVariant(disabled, false, 0, { agentIngestion: "inactive" })).toBe(
      "inactive",
    )
    expect(sidebarIngestionVariant(disabled, false, 0, { agentIngestion: "none" })).toBe("disabled")
    expect(sidebarIngestionVariant(disabled, false, 1, { agentIngestion: "running" })).toBe(
      "attention",
    )
    expect(
      sidebarIngestionVariant(
        makeHealth({ status: "degraded", ingestion: disabledIngestion }),
        false,
        0,
        { agentIngestion: "running" },
      ),
    ).toBe("degraded")
  })
})

describe("attentionParts", () => {
  it("counts advisories and agents without punctuation, and is empty when neither needs attention", () => {
    expect(attentionParts(0, 0)).toEqual([])
    expect(attentionParts(2)).toEqual(["2 advisories need attention"])
    expect(attentionParts(1, 1)).toEqual(["1 advisory needs attention", "1 agent needs attention"])
    expect(attentionParts(0, 3)).toEqual(["3 agents need attention"])
  })
})

describe("sidebarStatusTooltip", () => {
  it("keeps the base text and appends the advisory count", () => {
    expect(sidebarStatusTooltip("base", 0, "degraded")).toBe("base")
    expect(sidebarStatusTooltip("Service degraded - see Settings > Status", 1, "degraded")).toBe(
      "Service degraded - see Settings > Status. 1 advisory needs attention.",
    )
    expect(sidebarStatusTooltip("base.", 3, "degraded")).toBe(
      "base. 3 advisories need attention. See Settings > Status.",
    )
  })

  it("counts the actual attention tooltip without repeating its message", () => {
    expect(
      sidebarStatusTooltip("Advisories need attention - see Settings > Status", 2, "attention"),
    ).toBe("2 advisories need attention. See Settings > Status.")
  })

  it("points to Settings > Agents when only agents need attention", () => {
    expect(
      sidebarStatusTooltip("Advisories need attention - see Settings > Status", 0, "attention", 2),
    ).toBe("2 agents need attention. See Settings > Agents.")
    expect(sidebarStatusTooltip("base", 0, "attention", 1)).toBe(
      "1 agent needs attention. See Settings > Agents.",
    )
  })

  it("counts head advisories and agents together and points to Settings > Status", () => {
    expect(sidebarStatusTooltip("base", 1, "attention", 3)).toBe(
      "1 advisory needs attention. 3 agents need attention. See Settings > Status.",
    )
  })

  it("adds the agent count to a degraded head's tooltip", () => {
    expect(sidebarStatusTooltip("Service degraded - see Settings > Status", 0, "degraded", 1)).toBe(
      "Service degraded - see Settings > Status. 1 agent needs attention.",
    )
    expect(sidebarStatusTooltip("base.", 2, "degraded", 2)).toBe(
      "base. 2 advisories need attention. 2 agents need attention. See Settings > Status.",
    )
  })
})

describe("agentMoreProblemsText", () => {
  it("is null when the headline is the only problem", () => {
    expect(agentMoreProblemsText(0)).toBeNull()
  })
  it("counts the problems behind the headline", () => {
    expect(agentMoreProblemsText(1)).toBe("And 1 more problem.")
    expect(agentMoreProblemsText(3)).toBe("And 3 more problems.")
  })
})

describe("databaseState / geoipState", () => {
  it("database unreachable is red", () => {
    expect(databaseState(makeHealth({ database: { reachable: false } }))).toMatchObject({
      tone: "red",
      label: "Unreachable",
    })
    expect(databaseState(makeHealth())).toMatchObject({ tone: "emerald", label: "Connected" })
  })
  it("database reachable but services paused is amber", () => {
    const state = databaseState(
      makeHealth({ database: { reachable: true, servicesActive: false } }),
    )
    expect(state.tone).toBe("amber")
    expect(state.label).toBe("Reachable, services paused")
    expect(state.detail).toContain("recovery")
  })
  it("geoip missing is amber", () => {
    expect(
      geoipState(
        makeHealth({
          geoip: { available: false, dbBuildDate: null, asnAvailable: false, asnDbBuildDate: null },
        }),
      ),
    ).toMatchObject({
      tone: "amber",
      label: "Missing",
    })
    expect(geoipState(makeHealth())).toMatchObject({ tone: "emerald", label: "Available" })
  })
})

describe("crowdsecState", () => {
  const enabled: CrowdSecStatusResponse = { enabled: true, writeEnabled: true, lapiReachable: true }
  it("disabled integration is muted Disabled", () => {
    expect(crowdsecState({ ...enabled, enabled: false }, false)).toMatchObject({
      tone: "muted",
      label: "Disabled",
    })
  })
  it("reachable LAPI is emerald, unreachable is red", () => {
    expect(crowdsecState(enabled, false)).toMatchObject({
      tone: "emerald",
      label: "LAPI reachable",
    })
    expect(crowdsecState({ ...enabled, lapiReachable: false }, false)).toMatchObject({
      tone: "red",
      label: "LAPI unreachable",
    })
  })
  it("failed status query is muted Unavailable", () => {
    expect(crowdsecState(undefined, true)).toMatchObject({ tone: "muted", label: "Unavailable" })
  })
})

describe("accessLogFiles", () => {
  const files: LogFileView[] = [
    { name: "geometrikks.log", kind: "app", sizeBytes: 10, modifiedAt: null, available: true },
    { name: "access.log", kind: "access", sizeBytes: 20, modifiedAt: null, available: false },
  ]
  it("keeps only access entries and tolerates undefined", () => {
    expect(accessLogFiles(files).map((f) => f.name)).toEqual(["access.log"])
    expect(accessLogFiles(undefined)).toEqual([])
  })
})

describe("accessLogUnavailableLabel", () => {
  const file = (name: string): LogFileView => ({
    name,
    kind: "access",
    sizeBytes: 0,
    modifiedAt: null,
    available: false,
  })
  const healthWith = (
    unavailableSources: { kind: string; label: string; reason: string | null }[] | undefined,
    missingFiles: string[] = [],
  ) =>
    makeHealth({
      ingestion: {
        running: true,
        parsedLines: 0,
        pendingRecords: 0,
        missingFiles,
        unavailableSources,
        lastRecordAt: null,
      },
    })

  it("takes the reason of the file source with the same file name", () => {
    const health = healthWith([
      { kind: "file", label: "/var/log/nginx/access.log", reason: "missing" },
      { kind: "file", label: "/var/log/caddy/caddy.log", reason: "unreadable" },
    ])
    expect(accessLogUnavailableLabel(file("access.log"), health)).toBe("missing")
    expect(accessLogUnavailableLabel(file("caddy.log"), health)).toBe("not readable")
  })
  it("treats a bare missingFiles entry as missing", () => {
    expect(
      accessLogUnavailableLabel(
        file("access.log"),
        healthWith(undefined, ["nginx_logs/access.log"]),
      ),
    ).toBe("missing")
  })
  it("says unavailable when health has no matching source", () => {
    expect(accessLogUnavailableLabel(file("access.log"), healthWith([]))).toBe("unavailable")
    expect(accessLogUnavailableLabel(file("access.log"), undefined)).toBe("unavailable")
    expect(
      accessLogUnavailableLabel(
        file("access.log"),
        healthWith([{ kind: "loki", label: "access.log", reason: "unreachable" }]),
      ),
    ).toBe("unavailable")
  })
})

describe("formatSize", () => {
  it("formats B, KB, MB and GB", () => {
    expect(formatSize(512)).toBe("512 B")
    expect(formatSize(2048)).toBe("2.0 KB")
    expect(formatSize(3 * 1024 * 1024)).toBe("3.0 MB")
    expect(formatSize(107148991)).toBe("102.2 MB")
    expect(formatSize(4.5 * 1024 * 1024 * 1024)).toBe("4.5 GB")
  })
})

describe("formatApproxRows", () => {
  it("abbreviates large counts", () => {
    expect(formatApproxRows(739)).toBe("739")
    expect(formatApproxRows(2_234_663)).toBe("2.2M")
    expect(formatApproxRows(15_400)).toBe("15.4k")
    expect(formatApproxRows(null)).toBe("-")
  })
})

describe("compressionSummary", () => {
  const table = (before: number | null, after: number | null): HypertableStatsView => ({
    name: "t",
    approxRows: 1,
    totalBytes: 1,
    beforeCompressionBytes: before,
    afterCompressionBytes: after,
  })
  it("aggregates ratio across tables with compression stats", () => {
    const result = compressionSummary([
      table(400 * 1024 * 1024, 20 * 1024 * 1024),
      table(100 * 1024 * 1024, 30 * 1024 * 1024),
      table(null, null),
    ])
    expect(result).toBe("10.0x (500.0 MB compressed to 50.0 MB)")
  })
  it("is null when nothing is compressed yet", () => {
    expect(compressionSummary([table(null, null)])).toBeNull()
    expect(compressionSummary(undefined)).toBeNull()
  })
})

describe("relativeTime", () => {
  it("renders past, future and missing values", () => {
    expect(relativeTime("2026-07-31T09:57:00+00:00", NOW)).toBe("3m ago")
    expect(relativeTime("2026-08-02T10:00:00+00:00", NOW)).toBe("in 2d")
    expect(relativeTime(null, NOW)).toBe("never")
    expect(relativeTime(undefined, NOW)).toBe("never")
  })
  it("uses the largest sensible unit", () => {
    expect(relativeTime("2026-07-31T09:59:58+00:00", NOW)).toBe("2s ago")
    expect(relativeTime("2026-07-31T07:00:00+00:00", NOW)).toBe("3h ago")
  })
})

describe("formatUptime", () => {
  it("renders h/m for a started app and null when unknown", () => {
    expect(formatUptime("2026-07-31T07:48:00+00:00", NOW)).toBe("up 2h 12m")
    expect(formatUptime("2026-07-29T10:00:00+00:00", NOW)).toBe("up 2d 0h")
    expect(formatUptime("2026-07-31T09:59:30+00:00", NOW)).toBe("up <1m")
    expect(formatUptime(null, NOW)).toBeNull()
  })
})

describe("lastEventState", () => {
  it("is emerald with a recent event", () => {
    const state = lastEventState("2026-07-31T09:59:00+00:00", true, NOW)
    expect(state.tone).toBe("emerald")
    expect(state.label).toBe("1m ago")
  })
  it("is amber when running but stale beyond 15 minutes", () => {
    const state = lastEventState("2026-07-31T09:00:00+00:00", true, NOW)
    expect(state.tone).toBe("amber")
    expect(state.label).toBe("1h ago")
    expect(state.detail).toBeTruthy()
  })
  it("is muted when no event was ever ingested or not running", () => {
    expect(lastEventState(null, true, NOW)).toMatchObject({ tone: "muted", label: "never" })
    expect(lastEventState("2026-07-31T09:00:00+00:00", false, NOW).tone).toBe("muted")
  })
})

describe("schedulerJobState", () => {
  const job = (over: Partial<SchedulerJobView>): SchedulerJobView => ({
    id: "j",
    name: "Job",
    trigger: "interval",
    nextRunTime: null,
    lastRunTime: null,
    lastStatus: null,
    lastError: null,
    lastDurationSeconds: null,
    running: false,
    ...over,
  })
  it("maps states to tones", () => {
    expect(schedulerJobState(job({ running: true })).tone).toBe("accent")
    expect(schedulerJobState(job({ lastStatus: "error" })).tone).toBe("red")
    expect(schedulerJobState(job({ lastStatus: "missed" })).tone).toBe("amber")
    expect(schedulerJobState(job({ lastStatus: "success" })).tone).toBe("emerald")
    expect(schedulerJobState(job({})).tone).toBe("muted")
  })
})

describe("filterErrorRecords", () => {
  const rec = (level: string | undefined, event: string): LogRecord => ({
    level,
    event,
    timestamp: "2026-07-31T09:00:00+00:00",
  })
  it("keeps only error/critical, newest last-in-first, capped", () => {
    const records = [
      rec("info", "a"),
      rec("error", "b"),
      rec("warning", "c"),
      rec("critical", "d"),
      rec(undefined, "e"),
      rec("error", "f"),
    ]
    expect(filterErrorRecords(records, 2).map((r) => r.event)).toEqual(["f", "d"])
    expect(filterErrorRecords(undefined, 5)).toEqual([])
  })
})

describe("liveFeedState", () => {
  it("maps socket states; disconnected warns because the page actively probes", () => {
    expect(liveFeedState("connected")).toMatchObject({ tone: "emerald", label: "Connected" })
    expect(liveFeedState("connecting").tone).toBe("amber")
    const down = liveFeedState("disconnected")
    expect(down.tone).toBe("amber")
    expect(down.label).toBe("Not connected")
    expect(down.detail).toBeTruthy()
  })

  it("shows a server pause as an amber unavailable state", () => {
    const paused = liveFeedState("unavailable")
    expect(paused.tone).toBe("amber")
    expect(paused.label).toBe("Paused by server")
  })
})

describe("authState", () => {
  it("is muted while the mode is unknown", () => {
    expect(authState(undefined, false)).toEqual({ tone: "muted", label: "Unknown" })
  })

  it("is muted when the query failed", () => {
    expect(authState(undefined, true)).toEqual({ tone: "muted", label: "Unavailable" })
  })

  it("reports an active session login as healthy", () => {
    // Emerald, not muted: the hollow dot marks disabled things on this page.
    expect(authState({ mode: "session", username: "admin", provider: "password" }, false)).toEqual({
      tone: "emerald",
      label: "Session login active",
    })
  })

  it("names SSO when the session came from OIDC", () => {
    expect(authState({ mode: "session", username: "gil", provider: "oidc" }, false)).toEqual({
      tone: "emerald",
      label: "SSO login active",
    })
  })

  it("warns that a disabled deployment is wide open, without claiming a proxy", () => {
    const state = authState({ mode: "disabled" }, false)
    expect(state.tone).toBe("amber")
    expect(state.label).toBe("Disabled")
    expect(state.detail).toBe(
      "Built-in authentication is turned off (APP_AUTH_DISABLED=true). Anyone who can reach this app has full access.",
    )
    expect(state.detail).not.toMatch(/proxy/i)
  })
})

describe("oidcState", () => {
  const base: OidcStatus = {
    configured: true,
    providerName: "Authelia",
    issuer: "https://auth.example.com",
    discovery: "ok",
    detail: null,
    passwordLogin: true,
    idpLogout: false,
  }

  it("is absent when OIDC is not configured, unknown, or the query failed", () => {
    expect(oidcState(undefined, false)).toBeNull()
    expect(oidcState(base, true)).toBeNull()
    expect(oidcState({ ...base, configured: false }, false)).toBeNull()
  })

  it("is emerald when discovery succeeded", () => {
    expect(oidcState(base, false)).toEqual({ tone: "emerald", label: "IdP reachable" })
  })

  it("is red with the detail when discovery failed", () => {
    expect(
      oidcState(
        { ...base, discovery: "failed", detail: "discovery document answered HTTP 500" },
        false,
      ),
    ).toEqual({
      tone: "red",
      label: "Discovery failed",
      detail: "discovery document answered HTTP 500",
    })
  })

  it("is muted while discovery has not run yet", () => {
    expect(oidcState({ ...base, discovery: "pending" }, false)).toEqual({
      tone: "muted",
      label: "Checking identity provider",
    })
  })
})

describe("loginMethodBadges", () => {
  const base: OidcStatus = {
    configured: true,
    providerName: "Authelia",
    issuer: "https://auth.example.com",
    discovery: "ok",
    detail: null,
    passwordLogin: true,
    idpLogout: false,
  }

  it("is empty without OIDC", () => {
    expect(loginMethodBadges(undefined)).toEqual([])
    expect(loginMethodBadges({ ...base, configured: false })).toEqual([])
  })

  it("says whether the password form and IdP logout are on", () => {
    expect(loginMethodBadges(base)).toEqual(["password login on", "IdP logout off"])
    expect(loginMethodBadges({ ...base, passwordLogin: false, idpLogout: true })).toEqual([
      "password login off",
      "IdP logout on",
    ])
  })
})

describe("serverLocationRows", () => {
  it("is empty for undefined or no server locations", () => {
    expect(serverLocationRows(undefined)).toEqual([])
    expect(serverLocationRows({ default: null, locations: [] })).toEqual([])
  })
  it("formats coords to 2 decimals and passes through source", () => {
    const data: ServerLocationsResponse = {
      default: { latitude: 59.91, longitude: 10.75 },
      locations: [
        {
          server: "nginx-01",
          latitude: 59.913,
          longitude: 10.752,
          source: "auto",
          detectedAt: "2026-08-16T00:00:00+00:00",
          lastEventDay: "2026-08-23",
        },
        {
          server: "nginx-02",
          latitude: -33.868,
          longitude: 151.207,
          source: "override",
          detectedAt: null,
          lastEventDay: null,
        },
      ],
    }
    const now = Date.parse("2026-08-23T15:00:00Z")
    expect(serverLocationRows(data, now)).toEqual([
      {
        server: "nginx-01",
        coords: "59.91, 10.75",
        source: "auto",
        lastSeen: "Traffic today",
        stale: false,
      },
      {
        server: "nginx-02",
        coords: "-33.87, 151.21",
        source: "override",
        lastSeen: "No traffic",
        stale: false,
      },
    ])
  })
  it("flags auto rows with no traffic for two weeks as stale, never overrides", () => {
    const serverLocation = (
      server: string,
      source: "auto" | "override",
      lastEventDay: string | null,
    ) => ({
      server,
      latitude: 0,
      longitude: 0,
      source,
      detectedAt: null,
      lastEventDay,
    })
    const now = Date.parse("2026-08-23T15:00:00Z")
    const rows = serverLocationRows(
      {
        default: null,
        locations: [
          serverLocation("a", "auto", "2026-08-22"),
          serverLocation("b", "auto", "2026-08-01"),
          serverLocation("c", "auto", null),
          serverLocation("d", "override", null),
        ],
      },
      now,
    )
    expect(rows.map((r) => [r.lastSeen, r.stale])).toEqual([
      ["Traffic yesterday", false],
      ["Traffic 22d ago", true],
      ["No traffic", true],
      ["No traffic", false],
    ])
  })
})

describe("advisoryCards", () => {
  it("is empty when health is missing or clean", () => {
    expect(advisoryCards(undefined)).toEqual([])
    expect(advisoryCards(makeHealth())).toEqual([])
  })
  it("maps severities to tones", () => {
    const health = makeHealth({
      advisories: [
        { id: "server-name-pollution", severity: "warning", summary: "s", remedy: "cmd" },
        { id: "other", severity: "critical", summary: "c" },
      ],
    })
    const cards = advisoryCards(health)
    expect(cards).toHaveLength(2)
    expect(cards[0]).toMatchObject({ tone: "amber", label: "s", remedy: "cmd" })
    expect(cards[1]).toMatchObject({ tone: "red", label: "c" })
  })
  it("maps docsUrl onto advisory cards", () => {
    const health = {
      advisories: [
        {
          id: "proxy-peer-cdn",
          severity: "warning",
          summary: "s",
          detail: "d",
          remedy: "r",
          docsUrl: "https://example.test/proxy-setup",
        },
      ],
    } as unknown as HealthResponse
    const [card] = advisoryCards(health)
    expect(card.docsUrl).toBe("https://example.test/proxy-setup")
  })
  it("keeps one rename per line in the legacy env names remedy", () => {
    const remedy =
      "LOGPARSER_HOST_NAME → LOGPARSER_SERVER_NAME\nMAP_HOME_LATITUDE → MAP_SERVER_LATITUDE"
    const health = makeHealth({
      advisories: [{ id: "legacy-env-names", severity: "warning", summary: "s", remedy }],
    })
    const [card] = advisoryCards(health)
    expect(card.remedy?.split("\n")).toEqual([
      "LOGPARSER_HOST_NAME → LOGPARSER_SERVER_NAME",
      "MAP_HOME_LATITUDE → MAP_SERVER_LATITUDE",
    ])
  })
})

describe("statusProblems", () => {
  it("lists advisories and agent problems with critical ones first", () => {
    const rows = statusProblems(
      [{ id: "renamed-env", tone: "amber", label: "3 environment variables use their old names." }],
      [
        {
          instanceName: "edge",
          tone: "amber",
          summary: "edge is behind.",
          moreCount: 0,
          lastSeenAgo: "12s ago",
        },
        {
          instanceName: "agent",
          tone: "red",
          summary: "agent stopped checking in.",
          moreCount: 2,
          lastSeenAgo: "2d ago",
        },
      ],
    )
    expect(rows.map((row) => row.label)).toEqual([
      "agent stopped checking in.",
      "3 environment variables use their old names.",
      "edge is behind.",
    ])
    expect(rows[0]).toMatchObject({
      agentName: "agent",
      detail: "Last seen 2d ago, and 2 more problems",
    })
    expect(rows[2]).toMatchObject({ agentName: "edge", detail: "Last seen 12s ago" })
  })

  it("names a single extra problem in the singular", () => {
    const [row] = statusProblems(
      [],
      [
        {
          instanceName: "vps",
          tone: "amber",
          summary: "vps is behind.",
          moreCount: 1,
          lastSeenAgo: "3m ago",
        },
      ],
    )
    expect(row.detail).toBe("Last seen 3m ago, and 1 more problem")
  })
})

describe("verdictTitle", () => {
  it("counts the problems when something needs attention", () => {
    expect(verdictTitle({ tone: "amber", label: "Attention" }, 4)).toBe("4 things need attention")
    expect(verdictTitle({ tone: "amber", label: "Attention" }, 1)).toBe("1 thing needs attention")
  })

  it("keeps the overall label otherwise", () => {
    expect(verdictTitle({ tone: "emerald", label: "Healthy" }, 0)).toBe("Healthy")
    expect(verdictTitle({ tone: "amber", label: "Degraded" }, 2)).toBe("Degraded")
  })
})

describe("schedulerSummary", () => {
  const now = Date.parse("2026-10-29T12:00:00Z")
  const job = (overrides: Partial<SchedulerJobView>): SchedulerJobView =>
    ({
      id: "x",
      name: "x",
      running: false,
      lastStatus: "success",
      nextRunTime: null,
      ...overrides,
    }) as SchedulerJobView

  it("takes the worst job's light and the soonest next run", () => {
    const state = schedulerSummary(
      [
        job({ id: "a", nextRunTime: "2026-10-29T12:10:00+00:00" }),
        job({ id: "b", lastStatus: "error", nextRunTime: "2026-10-29T12:00:30Z" }),
      ],
      false,
      now,
    )
    expect(state).toMatchObject({ tone: "red", label: "2 jobs, 1 failed" })
    expect(state.detail).toBe(`Next ${relativeTime("2026-10-29T12:00:30Z", now)}`)
  })

  it("says when the job list is unavailable", () => {
    expect(schedulerSummary(undefined, true, now)).toEqual({ tone: "muted", label: "Unavailable" })
  })
})

describe("the status board", () => {
  const signal = (
    id: string,
    tone: BoardSignal["tone"] = "emerald",
    counts = true,
  ): BoardSignal => ({
    id,
    tone,
    counts,
  })
  const healthy = [signal("ingestion"), signal("database"), signal("crowdsec"), signal("errors")]

  describe("boardOrder", () => {
    it("keeps the given order when nothing is wrong", () => {
      expect(boardOrder(healthy)).toEqual(["ingestion", "database", "crowdsec", "errors"])
    })
    it("puts red rows first, then amber, each in the given order", () => {
      expect(
        boardOrder([
          signal("ingestion", "amber"),
          signal("database"),
          signal("crowdsec", "red"),
          signal("errors", "amber"),
        ]),
      ).toEqual(["crowdsec", "ingestion", "errors", "database"])
    })
    it("leaves muted rows in place: off or loading is not a problem", () => {
      expect(boardOrder([signal("ingestion"), signal("crowdsec", "muted")])).toEqual([
        "ingestion",
        "crowdsec",
      ])
    })
  })

  describe("boardSetAll", () => {
    const failing = [signal("ingestion"), signal("crowdsec", "red")]

    it("keeps every row open when a problem appears and when it clears", () => {
      const rows = [signal("ingestion"), signal("crowdsec")]
      const expanded = boardSetAll(initialBoard(rows, ["ingestion"]), rows, true)
      expect(boardObserve(expanded, failing).open).toEqual(["ingestion", "crowdsec"])

      const degraded = boardSetAll(initialBoard(failing, []), failing, true)
      expect(boardObserve(degraded, rows).open).toEqual(["ingestion", "crowdsec"])
    })

    it("keeps a problem closed when a held update applies, but opens it if it returns", () => {
      const rows = [signal("ingestion"), signal("crowdsec")]
      const collapsed = boardSetAll(initialBoard(rows, ["ingestion", "crowdsec"]), failing, false)
      const applied = boardObserve(collapsed, failing)
      expect(applied.order[0]).toBe("crowdsec")
      expect(applied.open).toEqual([])
      expect(boardObserve(boardObserve(applied, rows), failing).open).toEqual(["crowdsec"])
    })
  })

  describe("boardObserve", () => {
    it("starts in the given order with nothing open", () => {
      expect(boardObserve(EMPTY_BOARD, healthy)).toEqual({
        order: ["ingestion", "database", "crowdsec", "errors"],
        orderedFor: [],
        open: [],
        seen: [],
        autoOpened: [],
        defaultOpened: [],
      })
    })

    it("opens a problem row and moves it to the top", () => {
      const state = boardObserve(boardObserve(EMPTY_BOARD, healthy), [
        signal("ingestion"),
        signal("database"),
        signal("crowdsec", "red"),
        signal("errors"),
      ])
      expect(state.order[0]).toBe("crowdsec")
      expect(state.open).toEqual(["crowdsec"])
    })

    it("opens problems that are there on the first look", () => {
      const state = boardObserve(EMPTY_BOARD, [signal("ingestion", "amber"), signal("database")])
      expect(state.open).toEqual(["ingestion"])
    })

    it("keeps a closed problem row closed on the next poll", () => {
      const failing = [signal("ingestion"), signal("crowdsec", "red")]
      const closed = boardToggle(boardObserve(EMPTY_BOARD, failing), "crowdsec")
      expect(closed.open).toEqual([])
      expect(boardObserve(closed, failing).open).toEqual([])
    })

    it("returns the same state on a poll that changes nothing", () => {
      const failing = [signal("ingestion"), signal("crowdsec", "red")]
      const state = boardObserve(EMPTY_BOARD, failing)
      expect(boardObserve(state, failing)).toBe(state)
    })

    it("does not move rows when a problem only changes color", () => {
      const state = boardObserve(EMPTY_BOARD, [
        signal("ingestion", "amber"),
        signal("crowdsec", "red"),
      ])
      expect(state.order).toEqual(["crowdsec", "ingestion"])
      const next = boardObserve(state, [signal("ingestion", "red"), signal("crowdsec", "amber")])
      expect(next.order).toEqual(["crowdsec", "ingestion"])
    })

    it("closes a row it opened when the problem clears, and puts it back in place", () => {
      const state = boardObserve(EMPTY_BOARD, [signal("ingestion"), signal("crowdsec", "red")])
      const recovered = boardObserve(state, [signal("ingestion"), signal("crowdsec")])
      expect(recovered.open).toEqual([])
      expect(recovered.order).toEqual(["ingestion", "crowdsec"])
    })

    it("leaves a row the user opened open when its problem clears", () => {
      const opened = boardToggle(boardObserve(EMPTY_BOARD, [signal("ingestion")]), "ingestion")
      const failing = boardObserve(opened, [signal("ingestion", "amber")])
      expect(failing.autoOpened).toEqual([])
      expect(boardObserve(failing, [signal("ingestion")]).open).toEqual(["ingestion"])
    })

    it("stops managing a row the user toggled: reopening by hand survives recovery", () => {
      const state = boardObserve(EMPTY_BOARD, [signal("crowdsec", "red")])
      const reopened = boardToggle(boardToggle(state, "crowdsec"), "crowdsec")
      expect(boardObserve(reopened, [signal("crowdsec")]).open).toEqual(["crowdsec"])
    })

    it("opens a problem again when it comes back after clearing", () => {
      const first = boardToggle(boardObserve(EMPTY_BOARD, [signal("crowdsec", "red")]), "crowdsec")
      const cleared = boardObserve(first, [signal("crowdsec")])
      expect(boardObserve(cleared, [signal("crowdsec", "red")]).open).toEqual(["crowdsec"])
    })

    it("keeps a closed row closed when its state could not be read for a poll", () => {
      const failing = [signal("ingestion", "amber"), signal("crowdsec")]
      const closed = boardToggle(boardObserve(EMPTY_BOARD, failing), "ingestion", true)
      const unread = boardObserve(closed, [signal("ingestion", "muted"), signal("crowdsec")])
      expect(boardObserve(unread, failing).open).toEqual([])
    })

    it("keeps a problem row in place while its state could not be read", () => {
      const failing = [signal("ingestion"), signal("crowdsec", "red")]
      const state = boardObserve(EMPTY_BOARD, failing)
      const unread = boardObserve(state, [signal("ingestion"), signal("crowdsec", "muted")])
      expect(unread.order).toEqual(["crowdsec", "ingestion"])
      expect(boardObserve(unread, failing).order).toEqual(["crowdsec", "ingestion"])
    })

    it("keeps an unread problem above healthy rows when another row changes", () => {
      const state = boardObserve(EMPTY_BOARD, [
        signal("ingestion"),
        signal("crowdsec", "red"),
        signal("scheduler"),
      ])
      const unread = boardObserve(state, [
        signal("ingestion"),
        signal("crowdsec", "muted"),
        signal("scheduler", "amber"),
      ])
      expect(unread.order).toEqual(["crowdsec", "scheduler", "ingestion"])
      const confirmed = boardObserve(unread, [
        signal("ingestion"),
        signal("crowdsec", "red"),
        signal("scheduler", "amber"),
      ])
      expect(confirmed.order).toEqual(["crowdsec", "scheduler", "ingestion"])
    })

    it("keeps a row the board opened open while its state could not be read", () => {
      const failing = [signal("ingestion", "amber")]
      const opened = boardObserve(EMPTY_BOARD, failing)
      const unread = boardObserve(opened, [signal("ingestion", "muted")])
      expect(unread.open).toEqual(["ingestion"])
      expect(boardObserve(unread, [signal("ingestion")]).open).toEqual([])
    })

    it("does not reopen a problem row the user opened and closed before the board saw it", () => {
      // The board was held while CrowdSec failed, so it has not observed it yet.
      const held = boardObserve(EMPTY_BOARD, [signal("crowdsec")])
      const toggled = boardToggle(boardToggle(held, "crowdsec", true), "crowdsec", true)
      const applied = boardObserve(toggled, [signal("crowdsec", "red")])
      expect(applied.open).toEqual([])
      expect(applied.order).toEqual(["crowdsec"])
    })

    it("still moves a problem row the user toggled to the top when the hold ends", () => {
      const held = boardObserve(EMPTY_BOARD, [signal("ingestion"), signal("crowdsec")])
      const toggled = boardToggle(held, "crowdsec", true)
      const applied = boardObserve(toggled, [signal("ingestion"), signal("crowdsec", "red")])
      expect(applied.order).toEqual(["crowdsec", "ingestion"])
      expect(applied.open).toEqual(["crowdsec"])
    })

    it("moves a row that does not open by itself up, and leaves it closed", () => {
      const state = boardObserve(EMPTY_BOARD, [
        signal("ingestion"),
        { ...signal("errors", "amber", false), autoOpen: false },
      ])
      expect(state.order).toEqual(["errors", "ingestion"])
      expect(state.open).toEqual([])
    })

    it("starts with default-open rows open while nothing is wrong", () => {
      const state = initialBoard([signal("ingestion"), signal("database")], ["ingestion", "gone"])
      expect(state.open).toEqual(["ingestion"])
    })

    it("starts default-open rows closed when another row has a problem", () => {
      const state = initialBoard([signal("ingestion"), signal("crowdsec", "red")], ["ingestion"])
      expect(state.open).toEqual(["crowdsec"])
    })

    it("closes an untouched default-open row when a problem appears later", () => {
      const state = initialBoard([signal("ingestion"), signal("crowdsec", "muted")], ["ingestion"])
      expect(state.open).toEqual(["ingestion"])
      const failing = boardObserve(state, [signal("ingestion"), signal("crowdsec", "red")])
      expect(failing.open).toEqual(["crowdsec"])
    })

    it("keeps a default-open row open when the problem is its own", () => {
      const state = initialBoard([signal("ingestion"), signal("database")], ["ingestion"])
      const failing = boardObserve(state, [signal("ingestion", "amber"), signal("database")])
      expect(failing.open).toEqual(["ingestion"])
      expect(boardObserve(failing, [signal("ingestion"), signal("database")]).open).toEqual([
        "ingestion",
      ])
    })

    it("closes a default-open row that recovered from its own problem when another appears", () => {
      const atLoad = initialBoard([signal("ingestion", "amber"), signal("crowdsec")], ["ingestion"])
      expect(atLoad.open).toEqual(["ingestion"])
      const recovered = boardObserve(atLoad, [signal("ingestion"), signal("crowdsec")])
      expect(recovered.open).toEqual(["ingestion"])
      const crowdsecDown = boardObserve(recovered, [signal("ingestion"), signal("crowdsec", "red")])
      expect(crowdsecDown.open).toEqual(["crowdsec"])
    })

    it("closes an untouched default-open row when the user opened the new problem during a hold", () => {
      const state = initialBoard([signal("ingestion"), signal("crowdsec")], ["ingestion"])
      const toggled = boardToggle(state, "crowdsec", true)
      const applied = boardObserve(toggled, [signal("ingestion"), signal("crowdsec", "red")])
      expect(applied.open).toEqual(["crowdsec"])
    })

    it("closes an untouched default-open row when Recent errors moves up", () => {
      const state = initialBoard(
        [signal("ingestion"), signal("errors", "emerald", false)],
        ["ingestion"],
      )
      const errors = boardObserve(state, [
        signal("ingestion"),
        { ...signal("errors", "amber", false), autoOpen: false },
      ])
      expect(errors.open).toEqual([])
    })

    it("closes a default-open row that recovers while another problem lasts", () => {
      const atLoad = initialBoard(
        [signal("ingestion", "amber"), signal("crowdsec", "red")],
        ["ingestion"],
      )
      expect(atLoad.open).toEqual(["ingestion", "crowdsec"])
      const recovered = boardObserve(atLoad, [signal("ingestion"), signal("crowdsec", "red")])
      expect(recovered.open).toEqual(["crowdsec"])
    })

    it("keeps a default-open row with its own problem open through an unreadable poll", () => {
      const atLoad = initialBoard(
        [signal("ingestion", "amber"), signal("crowdsec", "red")],
        ["ingestion"],
      )
      const unread = boardObserve(atLoad, [signal("ingestion", "muted"), signal("crowdsec", "red")])
      expect(unread.open).toEqual(["ingestion", "crowdsec"])
      const confirmed = boardObserve(unread, [
        signal("ingestion", "amber"),
        signal("crowdsec", "red"),
      ])
      expect(confirmed.open).toEqual(["ingestion", "crowdsec"])
      const recovered = boardObserve(confirmed, [signal("ingestion"), signal("crowdsec", "red")])
      expect(recovered.open).toEqual(["crowdsec"])
    })

    it("closes a recovered default-open row while another problem could not be read", () => {
      const atLoad = initialBoard(
        [signal("ingestion", "amber"), signal("crowdsec", "red")],
        ["ingestion"],
      )
      const recovered = boardObserve(atLoad, [signal("ingestion"), signal("crowdsec", "muted")])
      expect(recovered.open).toEqual(["crowdsec"])
    })

    it("keeps a default-open row open for a problem that is a setting", () => {
      const state = initialBoard(
        [
          signal("ingestion"),
          { ...signal("auth", "amber", false), autoOpen: false, closesDefault: false },
        ],
        ["ingestion"],
      )
      expect(state.open).toEqual(["ingestion"])
      expect(state.order).toEqual(["auth", "ingestion"])
    })

    it("leaves a default-open row the user reopened alone when a problem appears", () => {
      const state = initialBoard([signal("ingestion"), signal("crowdsec")], ["ingestion"])
      const touched = boardToggle(boardToggle(state, "ingestion"), "ingestion")
      const failing = boardObserve(touched, [signal("ingestion"), signal("crowdsec", "red")])
      expect(failing.open).toEqual(["ingestion", "crowdsec"])
    })

    it("reorders when a row appears or goes", () => {
      const state = boardObserve(EMPTY_BOARD, [signal("ingestion"), signal("errors")])
      const withAgents = boardObserve(state, [
        signal("ingestion"),
        signal("agents"),
        signal("errors"),
      ])
      expect(withAgents.order).toEqual(["ingestion", "agents", "errors"])
      expect(boardObserve(withAgents, [signal("ingestion")]).order).toEqual(["ingestion"])
    })

    it("drops a row that went away from the open list", () => {
      const state = boardToggle(boardObserve(EMPTY_BOARD, [signal("locations")]), "locations")
      expect(boardObserve(state, []).open).toEqual([])
    })
  })

  describe("boardVerdict", () => {
    const healthyOverall = { tone: "emerald", label: "Healthy", detail: "x" } as const

    it("counts every row when nothing is wrong", () => {
      expect(boardVerdict(healthyOverall, healthy)).toEqual({
        tone: "emerald",
        icon: "healthy",
        label: "Healthy",
        detail: "All 4 components operational.",
      })
    })

    it("is Degraded with a count when a counted row is amber or red", () => {
      expect(
        boardVerdict(healthyOverall, [signal("a", "red"), signal("b"), signal("c")]),
      ).toMatchObject({
        tone: "amber",
        icon: "warning",
        label: "Degraded",
        detail: "1 of 3 components is not operational.",
      })
      expect(
        boardVerdict(healthyOverall, [signal("a", "red"), signal("b", "amber"), signal("c")])
          .detail,
      ).toBe("2 of 3 components are not operational.")
    })

    it("leaves rows that do not count out of the verdict", () => {
      expect(
        boardVerdict(healthyOverall, [signal("errors", "amber", false), signal("b")]),
      ).toMatchObject({ label: "Healthy", detail: "All 2 components operational." })
    })

    it("keeps the overall Attention line for advisories and agents", () => {
      const attention = {
        tone: "amber",
        label: "Attention",
        detail: "1 agent needs attention.",
      } as const
      expect(boardVerdict(attention, [signal("agents", "amber", false)])).toEqual({
        ...attention,
        icon: "warning",
      })
    })

    it("keeps Degraded from health when no row explains it", () => {
      const degraded = { tone: "amber", label: "Degraded", detail: "One or more." } as const
      expect(boardVerdict(degraded, healthy)).toMatchObject({
        label: "Degraded",
        detail: "One or more.",
      })
    })

    it("passes Unreachable and Loading through", () => {
      expect(boardVerdict({ tone: "red", label: "Unreachable" }, healthy).icon).toBe("down")
      expect(boardVerdict({ tone: "muted", label: "Loading" }, healthy).icon).toBe("loading")
    })
  })

  describe("row facts", () => {
    const now = Date.parse("2026-11-27T10:00:00Z")

    it("ageLabel says how old a build is", () => {
      expect(ageLabel("2026-11-06T10:00:00Z", now)).toBe("21d old")
    })

    it("sourcesPhrase counts sources and the ones that are down", () => {
      expect(sourcesPhrase(2, 0, "missing")).toBe("2 sources")
      expect(sourcesPhrase(1, 0, "missing")).toBe("1 source")
      expect(sourcesPhrase(2, 1, "missing")).toBe("1 of 2 sources missing")
      expect(sourcesPhrase(0, 0, "missing")).toBe("No sources")
    })

    it("unavailableSourcesWord names one shared reason, or falls back", () => {
      const health = (reasons: string[]) =>
        makeHealth({
          ingestion: {
            ...makeHealth().ingestion,
            unavailableSources: reasons.map((reason, index) => ({
              kind: "file",
              label: `f${index}`,
              reason,
            })),
          } as HealthIngestionStatus,
        })
      expect(unavailableSourcesWord(health(["missing", "missing"]))).toBe("missing")
      expect(unavailableSourcesWord(health(["unreadable"]))).toBe("not readable")
      expect(unavailableSourcesWord(health(["missing", "unreadable"]))).toBe("unavailable")
      expect(unavailableSourceCount(health(["missing", "unreadable"]))).toBe(2)
      expect(unavailableSourceCount(undefined)).toBe(0)
    })

    it("nextSchedulerJob picks the soonest job that is not running", () => {
      const job = (id: string, nextRunTime: string | null, running = false) =>
        ({ id, name: id, running, nextRunTime }) as SchedulerJobView
      expect(
        nextSchedulerJob([
          job("later", "2026-11-27T11:00:00Z"),
          job("busy", "2026-11-27T10:00:01Z", true),
          job("soon", "2026-11-27T10:00:05Z"),
          job("never", null),
        ])?.id,
      ).toBe("soon")
      expect(nextSchedulerJob([])).toBeNull()
      expect(nextSchedulerJob(undefined)).toBeNull()
    })

    it("locationsFact and locationsSource sum up the server locations", () => {
      const row = (server: string, source: "auto" | "override") => ({
        server,
        coords: "1.00, 2.00",
        source,
        lastSeen: "Traffic today",
        stale: false,
      })
      expect(locationsFact([row("edge", "auto"), row("homelab", "auto")])).toBe(
        "edge 1.00, 2.00 · homelab 1.00, 2.00",
      )
      expect(locationsSource([row("a", "auto"), row("b", "auto")])).toBe("auto")
      expect(locationsSource([row("a", "override")])).toBe("override")
      expect(locationsSource([row("a", "auto"), row("b", "override")])).toBe("1 auto, 1 override")
    })
  })

  describe("panel values", () => {
    it("clockOrDate shows a clock for today and a date otherwise", () => {
      const now = Date.parse("2026-11-27T12:00:00")
      expect(clockOrDate("2026-11-27T10:26:57", now)).toBe(
        new Date("2026-11-27T10:26:57").toLocaleTimeString(),
      )
      expect(clockOrDate("2026-11-20T10:26:57", now)).not.toBe(
        new Date("2026-11-20T10:26:57").toLocaleTimeString(),
      )
    })

    it("compressionRatio is per table, with a dash before compression", () => {
      const table = (before: number | null, after: number | null) =>
        ({ beforeCompressionBytes: before, afterCompressionBytes: after }) as HypertableStatsView
      expect(compressionRatio(table(3200, 1000))).toBe("3.2x")
      expect(compressionRatio(table(null, null))).toBe("-")
      expect(compressionRatio(table(0, 0))).toBe("-")
    })
  })

  it("sinceLabel reads a time within a second of now as 0s ago", () => {
    const now = Date.parse("2026-11-27T10:00:00Z")
    expect(sinceLabel("2026-11-27T09:59:57Z", now)).toBe("3s ago")
    expect(sinceLabel("2026-11-27T10:00:00.400Z", now)).toBe("0s ago")
    expect(sinceLabel("2026-11-27T10:02:00Z", now)).toBe("in 2m")
    expect(sinceLabel(null, now)).toBe("never")
  })

  it("untilLabel says now once a time is due", () => {
    const now = Date.parse("2026-11-27T10:00:00Z")
    expect(untilLabel("2026-11-27T10:00:04Z", now)).toBe("in 4s")
    expect(untilLabel("2026-11-27T09:59:59Z", now)).toBe("now")
    expect(untilLabel("2026-11-27T10:00:00.500Z", now)).toBe("now")
  })
})

describe("errorSourceTone", () => {
  const available = { available: true, reason: null }
  const missing = { available: false, reason: "missing" }

  it("is green while the file is available, on both surfaces", () => {
    expect(errorSourceTone(available, "board")).toBe("emerald")
    expect(errorSourceTone(available, "drawer")).toBe("emerald")
  })

  it("uses the access sources' tone for an unavailable file", () => {
    expect(errorSourceTone(missing, "board")).toBe("amber")
    expect(errorSourceTone(missing, "drawer")).toBe("red")
  })
})

describe("errorSourceLabel", () => {
  it("says a file is missing or unreadable plainly", () => {
    expect(errorSourceLabel({ available: false, reason: "missing" })).toBe("missing")
    expect(errorSourceLabel({ available: false, reason: "unreadable" })).toBe("not readable")
  })

  it("names Loki unreachable and rejected states", () => {
    expect(errorSourceLabel({ available: false, reason: "unreachable" })).toBe("unreachable")
    expect(errorSourceLabel({ available: false, reason: "rejected" })).toBe("rejected by Loki")
  })

  it("says paused ingestion waits for the database", () => {
    expect(errorSourceLabel({ available: false, reason: "paused" })).toBe(
      "waiting for the database",
    )
  })

  it("points a failure at the server log without saying ingestion stopped", () => {
    const label = errorSourceLabel({ available: false, reason: "failed" })
    expect(label).toBe("failed, see the server log")
    expect(label).not.toMatch(/stop/)
  })

  it("falls back to unavailable for a reason it does not know", () => {
    expect(errorSourceLabel({ available: false, reason: null })).toBe("unavailable")
    expect(errorSourceLabel({ available: false, reason: "other" })).toBe("unavailable")
  })

  it("reads available for an available file", () => {
    expect(errorSourceLabel({ available: true, reason: null })).toBe("available")
  })
})

describe("rejected log formats", () => {
  type Ingestion = HealthResponse["ingestion"]
  type Rejected = NonNullable<Ingestion["formatRejectedSources"]>[number]
  const rejected = (overrides: Partial<Rejected> = {}): Rejected => ({
    kind: "file",
    label: "/b/access.log",
    reason: "no-match",
    format: "traefik-json",
    detectedFormat: "geometrikks-json",
    ...overrides,
  })
  const advisory = { id: "log-format-rejected", severity: "warning" as const, summary: "x" }
  const healthWith = (ingestion: Partial<Ingestion>, overrides: Partial<HealthResponse> = {}) =>
    makeHealth({
      ingestion: {
        running: true,
        parsedLines: 10,
        pendingRecords: 0,
        missingFiles: [],
        lastRecordAt: null,
        ...ingestion,
      },
      ...overrides,
    })
  const file = (name: string, path?: string | null, available = true): LogFileView => ({
    name,
    path,
    kind: "access",
    sizeBytes: 0,
    modifiedAt: null,
    available,
  })

  describe("formatRejectionText", () => {
    it("names the format, the reason and what the lines look like", () => {
      expect(formatRejectionText("no-match", "traefik-json", "geometrikks-json")).toBe(
        "traefik-json rejected, looks like geometrikks-json",
      )
      expect(formatRejectionText("no-match", "traefik-json", null)).toBe("traefik-json rejected")
      expect(formatRejectionText("geo-only", "nginx", undefined)).toBe("nginx: access logs off")
      expect(formatRejectionText("geo-only", "nginx", "caddy-json")).toBe(
        "nginx: access logs off, looks like caddy-json",
      )
    })
    it("still says what happened when the format is unknown", () => {
      expect(formatRejectionText("no-match", null, null)).toBe("format rejected")
      expect(formatRejectionText("geo-only", undefined, null)).toBe("access logs off")
    })
  })

  describe("fileHealthLabelMatches", () => {
    it("compares the full path when the file list has one", () => {
      const second = file("access.log.2", "/b/access.log")
      expect(fileHealthLabelMatches(second, "/b/access.log")).toBe(true)
      expect(fileHealthLabelMatches(second, "/a/access.log")).toBe(false)
      const first = file("access.log", "/a/access.log")
      expect(fileHealthLabelMatches(first, "/a/access.log")).toBe(true)
      expect(fileHealthLabelMatches(first, "/b/access.log")).toBe(false)
    })
    it("falls back to the file name for an older backend", () => {
      expect(fileHealthLabelMatches(file("access.log"), "/var/log/nginx/access.log")).toBe(true)
      expect(fileHealthLabelMatches(file("access.log", null), "/var/log/caddy.log")).toBe(false)
    })
  })

  describe("rejectedSourceFor", () => {
    it("marks only the rejected file when two share a file name", () => {
      const health = healthWith({ formatRejectedSources: [rejected()] })
      const files = [file("access.log", "/a/access.log"), file("access.log.2", "/b/access.log")]
      const marked = files.filter((candidate) =>
        rejectedSourceFor(health, "file", (label) => fileHealthLabelMatches(candidate, label)),
      )
      expect(marked.map((candidate) => candidate.name)).toEqual(["access.log.2"])
    })
    it("matches Loki sources by their loki:N label and keeps kinds apart", () => {
      const health = healthWith({
        formatRejectedSources: [rejected({ kind: "loki", label: "loki:1" })],
      })
      expect(rejectedSourceFor(health, "loki", (label) => label === "loki:1")?.format).toBe(
        "traefik-json",
      )
      expect(rejectedSourceFor(health, "file", (label) => label === "loki:1")).toBeUndefined()
      expect(rejectedSourceFor(undefined, "loki", () => true)).toBeUndefined()
      expect(rejectedSourceFor(healthWith({}), "loki", () => true)).toBeUndefined()
    })
  })

  it("words a /health entry with sourceRejectionText", () => {
    expect(sourceRejectionText(rejected())).toBe(
      "traefik-json rejected, looks like geometrikks-json",
    )
    expect(sourceRejectionText(rejected({ reason: "geo-only", detectedFormat: null }))).toBe(
      "traefik-json: access logs off",
    )
  })

  describe("fileRowState and lokiRowState", () => {
    it("shows the rejection on an available rejected file", () => {
      const health = healthWith({ formatRejectedSources: [rejected()] })
      const row = fileRowState(health, {
        ...file("access.log.2", "/b/access.log"),
        available: true,
      })
      expect(row.available).toBe(true)
      expect(row.rejection?.format).toBe("traefik-json")
    })
    it("lets /health's unavailable file win over a stale file list", () => {
      const health = healthWith({
        formatRejectedSources: [rejected()],
        unavailableSources: [{ kind: "file", label: "/b/access.log", reason: "missing" }],
      })
      const row = fileRowState(health, {
        ...file("access.log.2", "/b/access.log"),
        available: true,
      })
      expect(row).toEqual({ available: false, unavailableReason: "missing" })
    })
    it("lets /health's unavailable Loki query win over a stale source list", () => {
      const health = healthWith({
        formatRejectedSources: [rejected({ kind: "loki", label: "loki:1" })],
        unavailableSources: [{ kind: "loki", label: "loki:1", reason: "rejected" }],
      })
      const row = lokiRowState(health, { label: "loki:1", available: true })
      expect(row).toEqual({ available: false, unavailableReason: "rejected" })
    })
    it("keeps a source the list calls unavailable unavailable", () => {
      const health = healthWith({
        formatRejectedSources: [rejected({ kind: "loki", label: "loki:1" })],
      })
      expect(lokiRowState(health, { label: "loki:1", available: false })).toEqual({
        available: false,
      })
    })
    it("ignores an unavailable entry of the other kind or another label", () => {
      const health = healthWith({
        unavailableSources: [
          { kind: "loki", label: "/b/access.log", reason: "unreachable" },
          { kind: "file", label: "/a/access.log", reason: "missing" },
        ],
      })
      expect(fileRowState(health, file("access.log.2", "/b/access.log"))).toEqual({
        available: true,
      })
    })
    it("keeps an older backend's file list for rows without a path", () => {
      const health = healthWith({
        unavailableSources: [{ kind: "file", label: "/b/access.log", reason: "missing" }],
      })
      expect(fileRowState(health, file("access.log"))).toEqual({ available: true })
      expect(fileRowState(health, file("access.log.2", undefined, false))).toEqual({
        available: false,
      })
    })
  })

  it("resolves an unavailable access.log.2 by its path", () => {
    const health = healthWith({
      unavailableSources: [
        { kind: "file", label: "/a/access.log", reason: "missing" },
        { kind: "file", label: "/b/access.log", reason: "unreadable" },
      ],
    })
    expect(accessLogUnavailableLabel(file("access.log.2", "/b/access.log", false), health)).toBe(
      "not readable",
    )
    expect(accessLogUnavailableLabel(file("access.log", "/a/access.log", false), health)).toBe(
      "missing",
    )
  })

  describe("ingestionState and ingestionCounts", () => {
    it("is amber when a format is rejected and nothing is unavailable", () => {
      const health = healthWith({ formatRejectedSources: [rejected()] })
      expect(ingestionState(health, false)).toMatchObject({
        tone: "amber",
        label: "Running, log format rejected",
        detail:
          "GeoMetrikks rejected a source's log format. The advisory names each source and the fix.",
      })
      expect(ingestionCounts(health)).toBe(false)
    })
    it("lets an unavailable source win and count", () => {
      const health = healthWith({
        formatRejectedSources: [rejected()],
        unavailableSources: [{ kind: "file", label: "/a/access.log", reason: "missing" }],
      })
      expect(ingestionState(health, false).label).toBe("Running, log file missing")
      expect(ingestionCounts(health)).toBe(true)
    })
    it("counts every other state", () => {
      expect(ingestionCounts(healthWith({}))).toBe(true)
      expect(ingestionCounts(undefined)).toBe(true)
      expect(ingestionCounts(healthWith({ running: false }))).toBe(true)
    })
    it("leaves the board on Attention, not Degraded, for a rejection alone", () => {
      const health = healthWith({ formatRejectedSources: [rejected()] }, { advisories: [advisory] })
      const signals: BoardSignal[] = [
        {
          id: "ingestion",
          tone: ingestionState(health, false).tone,
          counts: ingestionCounts(health),
        },
        { id: "database", tone: "emerald", counts: true },
      ]
      expect(boardVerdict(overallState(health, false), signals)).toMatchObject({
        label: "Attention",
        icon: "warning",
      })
    })
  })

  it("shows attention in the sidebar of a disabled head when an agent's format is rejected", () => {
    const disabledHeadHealth = healthWith({ running: false, status: "disabled" })
    expect(sidebarIngestionVariant(disabledHeadHealth, false, 1)).toBe("attention")
  })
})

describe("errorSourceSkippedText", () => {
  it("returns null when missing, zero or negative and formats positive counts", () => {
    expect(errorSourceSkippedText(undefined)).toBeNull()
    expect(errorSourceSkippedText(0)).toBeNull()
    expect(errorSourceSkippedText(-1)).toBeNull()
    expect(errorSourceSkippedText(1)).toBe("1 skipped")
    expect(errorSourceSkippedText(1234)).toBe(`${(1234).toLocaleString()} skipped`)
  })
})

describe("errorSourceTone and errorSourceLabel defaults", () => {
  it("treats omitted available as available", () => {
    expect(errorSourceTone({}, "board")).toBe("emerald")
    expect(errorSourceTone({}, "drawer")).toBe("emerald")
    expect(errorSourceLabel({})).toBe("available")
    expect(errorSourceTone({ available: false, reason: "paused" }, "drawer")).toBe("red")
    expect(errorSourceLabel({ available: false, reason: "paused" })).toBe(
      "waiting for the database",
    )
  })
})

describe("errorTotalsParts", () => {
  it("is empty when stats are missing, null or both counts are zero", () => {
    expect(errorTotalsParts(undefined)).toEqual([])
    expect(errorTotalsParts(null)).toEqual([])
    expect(errorTotalsParts({})).toEqual([])
    expect(errorTotalsParts({ errorIgnoredLines: 0, errorDroppedLines: 0 })).toEqual([])
  })

  it("uses singular and plural entry nouns and keeps only non-zero parts", () => {
    expect(errorTotalsParts({ errorIgnoredLines: 1, errorDroppedLines: 0 })).toEqual([
      { kind: "ignored", text: "1 entry ignored by LOGPARSER_IGNORE_IPS" },
    ])
    expect(errorTotalsParts({ errorIgnoredLines: 0, errorDroppedLines: 1 })).toEqual([
      { kind: "dropped", text: "1 entry lost to failed database writes" },
    ])
    expect(errorTotalsParts({ errorIgnoredLines: 12, errorDroppedLines: 3 })).toEqual([
      { kind: "ignored", text: "12 entries ignored by LOGPARSER_IGNORE_IPS" },
      { kind: "dropped", text: "3 entries lost to failed database writes" },
    ])
  })
})
