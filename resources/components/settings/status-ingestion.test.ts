import { describe, expect, it } from "vite-plus/test"
import type { HealthResponse } from "@/lib/api"
import type {
  IngestionStatsResponse,
  InstancesResponse,
  InstanceView,
  LogFileView,
} from "@/generated/api/types.gen"
import { agentsNeedingAttention } from "@/components/settings/agents-logic"
import {
  boardVerdict,
  overallState,
  sidebarIngestionVariant,
} from "@/components/settings/status-logic"
import {
  agentSidebarIngestion,
  resolveIngestionView,
  type ResolveIngestionInput,
} from "@/components/settings/status-ingestion"

const HEAD_HEALTH_DISABLED: HealthResponse = {
  status: "healthy",
  startedAt: "2026-12-06T18:00:00Z",
  timestamp: "2026-12-06T18:30:00Z",
  ingestion: {
    running: false,
    parsedLines: 0,
    pendingRecords: 0,
    missingFiles: [],
    lastRecordAt: null,
    status: "disabled",
  },
  database: { reachable: true, servicesActive: true },
  geoip: {
    available: true,
    dbBuildDate: "2026-12-01T00:00:00Z",
    asnAvailable: false,
    asnDbBuildDate: null,
  },
  crowdsec: { enabled: false, lapiReachable: null },
  advisories: [],
}

const HEAD_HEALTH_RUNNING: HealthResponse = {
  ...HEAD_HEALTH_DISABLED,
  ingestion: {
    running: true,
    parsedLines: 420,
    pendingRecords: 2,
    missingFiles: [],
    lastRecordAt: "2026-12-06T18:29:55Z",
    status: "running",
  },
}

const EMPTY_STATS: IngestionStatsResponse = {
  totalParsedLines: 0,
  totalSkippedLines: 0,
  totalPendingRecords: 0,
  totalIgnoredLines: 0,
  totalProcessed: 0,
  isRunning: false,
  lokiSources: [],
  errorSources: [],
  errorIgnoredLines: 0,
  errorDroppedLines: 0,
}

function makeInstance(overrides: Partial<InstanceView> = {}): InstanceView {
  return {
    instanceName: "nostromo-agent",
    mode: "agent",
    appVersion: "0.28.0.dev12",
    schemaRevision: "0026",
    bootId: "boot-1",
    startedAt: "2026-12-06T16:00:00Z",
    lastSeen: "2026-12-06T18:29:45Z",
    isSelf: false,
    checkingIn: true,
    status: "ok",
    problems: [],
    health: {
      status: "healthy",
      startedAt: "2026-12-06T16:00:00Z",
      timestamp: "2026-12-06T18:29:45Z",
      mode: "agent",
      schemaWait: "ready",
      ingestion: {
        running: true,
        parsedLines: 1200,
        pendingRecords: 4,
        missingFiles: [],
        unavailableSources: [],
        formatRejectedSources: [],
        lastRecordAt: "2026-12-06T18:29:40Z",
        status: "running",
        failedBatches: 0,
        failedRecords: 0,
        publishDropped: 0,
      },
      database: { reachable: true, servicesActive: true },
      geoip: {
        available: true,
        dbBuildDate: "2026-12-01T00:00:00Z",
        asnAvailable: false,
        asnDbBuildDate: null,
      },
      crowdsec: { enabled: false, lapiReachable: null },
      advisories: [],
    },
    payload: {
      processedRecords: 1180,
      skippedLines: 12,
      ignoredLines: 8,
      sources: [
        {
          kind: "file",
          label: "/var/log/nginx/access.log",
          serverName: "nostromo",
          logFormat: "geometrikks-json",
          available: true,
          parsedLines: 1200,
          sizeBytes: 512_000,
          modifiedAt: "2026-12-06T18:29:40Z",
          lastReadAt: "2026-12-06T18:29:40Z",
        },
      ],
      errorSources: [],
      errorIgnoredLines: 0,
      errorDroppedLines: 0,
    },
    serverLocations: [],
    ...overrides,
  }
}

function makeInstancesResponse(
  instances: InstanceView[],
  headName = "nostromo-head",
): InstancesResponse {
  return {
    checkedAt: "2026-12-06T18:30:00Z",
    head: {
      instanceName: headName,
      appVersion: "0.28.0.dev12",
      schemaRevision: "0026",
    },
    instances,
  }
}

function baseInput(overrides: Partial<ResolveIngestionInput> = {}): ResolveIngestionInput {
  return {
    health: HEAD_HEALTH_DISABLED,
    healthError: false,
    stats: EMPTY_STATS,
    statsError: false,
    accessFiles: [],
    filesLoaded: true,
    filesError: false,
    instances: makeInstancesResponse([]),
    instancesLoading: false,
    instancesError: false,
    ...overrides,
  }
}

describe("resolveIngestionView", () => {
  it("stays in local mode when head ingestion is enabled, ignoring agents", () => {
    const file: LogFileView = {
      name: "access.log",
      kind: "access",
      sizeBytes: 2048,
      modifiedAt: "2026-12-06T18:29:50Z",
      available: true,
      path: "/logs/access.log",
    }
    const view = resolveIngestionView(
      baseInput({
        health: HEAD_HEALTH_RUNNING,
        stats: {
          ...EMPTY_STATS,
          totalParsedLines: 420,
          totalProcessed: 400,
          totalSkippedLines: 10,
          totalIgnoredLines: 5,
          totalPendingRecords: 2,
          isRunning: true,
        },
        accessFiles: [file],
        instances: makeInstancesResponse([makeInstance()]),
      }),
    )

    expect(view.mode).toBe("local")
    expect(view.state).toEqual({ tone: "emerald", label: "Running" })
    expect(view.counts).toBe(true)
    expect(view.counters.parsedLines).toBe(420)
    expect(view.counters.processed).toBe(400)
    expect(view.tileSub).toBe("420 lines parsed")
    expect(view.accessFiles).toHaveLength(1)
    expect(view.accessFiles[0].path).toBe("/logs/access.log")
    expect(view.agentsLink).toBeUndefined()
  })

  it("checks healthError before delegating so stale disabled health stays Unknown", () => {
    const view = resolveIngestionView(
      baseInput({
        health: HEAD_HEALTH_DISABLED,
        healthError: true,
        instances: makeInstancesResponse([makeInstance()]),
      }),
    )

    expect(view.mode).toBe("local")
    expect(view.state).toEqual({ tone: "muted", label: "Unknown" })
    expect(view.agentsLink).toBeUndefined()
  })

  it("shows Loading on a disabled head while instances are still loading", () => {
    const view = resolveIngestionView(
      baseInput({
        instances: undefined,
        instancesLoading: true,
        instancesError: false,
      }),
    )

    expect(view.mode).toBe("loading")
    expect(view.state).toEqual({ tone: "muted", label: "Loading" })
    expect(view.counts).toBe(false)
    expect(view.showCounters).toBe(false)
    expect(view.showAccessSources).toBe(false)
    expect(view.tileSub).toBeUndefined()
  })

  it("shows Unknown and ignores stale cached instances when instancesError is true", () => {
    const view = resolveIngestionView(
      baseInput({
        instances: makeInstancesResponse([makeInstance()]),
        instancesError: true,
      }),
    )

    expect(view.mode).toBe("error")
    expect(view.state).toEqual({
      tone: "muted",
      label: "Unknown",
      detail: "The agent list could not be read.",
    })
    expect(view.fact).toEqual({ kind: "text", text: "The agent list could not be read" })
    expect(view.counts).toBe(false)
    expect(view.showCounters).toBe(false)
    expect(view.accessFiles).toEqual([])
  })

  it("keeps Disabled when a UI-only head has no registered agents", () => {
    const view = resolveIngestionView(baseInput({ instances: makeInstancesResponse([]) }))

    expect(view.mode).toBe("local")
    expect(view.state.tone).toBe("muted")
    expect(view.state.label).toBe("Disabled")
    expect(view.fact).toEqual({ kind: "text", text: "Log tailing is turned off" })
    expect(view.showAccessSources).toBe(false)
    expect(view.agentsLink).toBeUndefined()
  })

  it("shows full ingestion data for a single healthy agent, decoupled from head stats/files errors", () => {
    const agent = makeInstance({
      payload: {
        processedRecords: 1180,
        skippedLines: 12,
        ignoredLines: 8,
        sources: [
          {
            kind: "file",
            label: "/var/log/nginx/access.log",
            serverName: "nostromo",
            logFormat: "geometrikks-json",
            available: true,
            parsedLines: 1200,
            sizeBytes: 512_000,
            modifiedAt: "2026-12-06T18:29:40Z",
          },
          {
            kind: "loki",
            label: '{job="caddy"}',
            serverName: "nostromo",
            logFormat: "caddy-json",
            available: true,
            parsedLines: 300,
          },
        ],
        errorSources: [
          {
            path: "/var/log/nginx/error.log",
            logFormat: "nginx",
            serverName: "nostromo",
            available: true,
            linesRead: 42,
            skippedLines: 3,
            sizeBytes: 8_192,
          },
        ],
        errorIgnoredLines: 2,
        errorDroppedLines: 1,
      },
    })
    const selfRow = makeInstance({
      instanceName: "nostromo-head",
      mode: "full",
      isSelf: true,
      health: { ...HEAD_HEALTH_DISABLED, mode: "full" },
      payload: {
        sources: [],
        errorSources: [],
        errorIgnoredLines: 99,
        errorDroppedLines: 99,
      },
    })

    const view = resolveIngestionView(
      baseInput({
        statsError: true,
        filesError: true,
        instances: makeInstancesResponse([selfRow, agent]),
      }),
    )

    expect(view.mode).toBe("delegated")
    expect(view.state).toEqual({ tone: "emerald", label: "Running" })
    expect(view.counts).toBe(false)
    expect(view.showCounters).toBe(true)
    expect(view.countersError).toBe(false)
    expect(view.accessFilesError).toBe(false)
    expect(view.counters).toEqual({
      parsedLines: 1200,
      processed: 1180,
      skipped: 12,
      ignored: 8,
      pending: 4,
      failedBatches: 0,
      failedRecords: 0,
      lastRecordAt: "2026-12-06T18:29:40Z",
      running: true,
    })
    expect(view.fact).toEqual({
      kind: "live",
      sourcesPrefix: "2 sources · ",
      lastRecordAt: "2026-12-06T18:29:40Z",
    })
    expect(view.end).toBe("via nostromo-agent")
    expect(view.caption).toEqual({
      kind: "single-agent",
      instanceName: "nostromo-agent",
      startedAt: "2026-12-06T16:00:00Z",
    })
    expect(view.tileSub).toBe("1,200 lines parsed")
    expect(view.accessFiles).toHaveLength(1)
    expect(view.accessFiles[0]).toMatchObject({
      path: "/var/log/nginx/access.log",
      instanceName: undefined,
      sizeBytes: 512_000,
      modifiedAt: "2026-12-06T18:29:40Z",
      live: true,
    })
    expect(view.lokiSources).toHaveLength(1)
    expect(view.lokiSources[0]).toMatchObject({
      query: '{job="caddy"}',
      server: "nostromo",
      parsedLines: 300,
      logFormat: "caddy-json",
    })
    expect(view.errorSources).toHaveLength(1)
    expect(view.errorSources[0]).toMatchObject({
      path: "/var/log/nginx/error.log",
      instanceName: undefined,
      linesRead: 42,
      skippedLines: 3,
      sizeBytes: 8_192,
    })
    // Self row's error totals must not be double-counted.
    expect(view.errorTotals).toEqual([
      { kind: "ignored", text: "2 entries ignored by LOGPARSER_IGNORE_IPS" },
      { kind: "dropped", text: "1 entry lost to failed database writes" },
    ])
    expect(view.agentsLink).toEqual({
      to: "/settings/agents",
      label: "Open Agents",
      search: { instance: "nostromo-agent" },
    })
  })

  it("combines multiple agents with full paths, unique keys, and newest lastRecordAt", () => {
    const edge1 = makeInstance({
      instanceName: "edge-01",
      health: {
        ...makeInstance().health!,
        ingestion: {
          ...makeInstance().health!.ingestion,
          parsedLines: 500,
          pendingRecords: 1,
          lastRecordAt: "2026-12-06T18:29:10Z",
        },
      },
      payload: {
        processedRecords: 490,
        skippedLines: 5,
        ignoredLines: 2,
        sources: [
          {
            kind: "file",
            label: "/var/log/nginx/access.log",
            serverName: "edge-01",
            available: true,
            sizeBytes: 1000,
          },
        ],
      },
    })
    const edge2 = makeInstance({
      instanceName: "edge-02",
      health: {
        ...makeInstance().health!,
        ingestion: {
          ...makeInstance().health!.ingestion,
          parsedLines: 700,
          pendingRecords: 3,
          lastRecordAt: "2026-12-06T18:29:50Z",
        },
      },
      payload: {
        processedRecords: 680,
        skippedLines: 7,
        ignoredLines: 4,
        sources: [
          {
            kind: "file",
            label: "/srv/site-a/access.log",
            serverName: "edge-02",
            available: true,
            sizeBytes: 2000,
          },
          {
            kind: "file",
            label: "/srv/site-b/access.log",
            serverName: "edge-02",
            available: true,
            sizeBytes: 3000,
          },
          {
            kind: "loki",
            label: '{job="traefik"}',
            serverName: "edge-02",
            available: true,
            parsedLines: 50,
          },
        ],
      },
    })

    const view = resolveIngestionView(
      baseInput({ instances: makeInstancesResponse([edge1, edge2]) }),
    )

    expect(view.counters.parsedLines).toBe(1200)
    expect(view.counters.processed).toBe(1170)
    expect(view.counters.skipped).toBe(12)
    expect(view.counters.ignored).toBe(6)
    expect(view.counters.pending).toBe(4)
    expect(view.counters.lastRecordAt).toBe("2026-12-06T18:29:50Z")
    expect(view.end).toBe("2 agents")
    expect(view.caption).toEqual({
      kind: "text",
      text: "Combined across 2 agents since each started.",
    })
    expect(view.agentsLink).toEqual({ to: "/settings/agents", label: "Open Agents" })

    expect(view.accessFiles.map((f) => [f.instanceName, f.path])).toEqual([
      ["edge-01", "/var/log/nginx/access.log"],
      ["edge-02", "/srv/site-a/access.log"],
      ["edge-02", "/srv/site-b/access.log"],
    ])
    expect(new Set(view.accessFiles.map((f) => f.key)).size).toBe(3)
    // Loki row omits instanceName when it matches server.
    expect(view.lokiSources[0].instanceName).toBeUndefined()
  })

  it("blanks Processed/Skipped/Ignored when an older agent omits them, and falls back modifiedAt to lastReadAt only when available", () => {
    const legacy = makeInstance({
      instanceName: "legacy-agent",
      health: {
        ...makeInstance().health!,
        ingestion: {
          ...makeInstance().health!.ingestion,
          formatRejectedSources: [
            {
              kind: "file",
              label: "/logs/bad.log",
              reason: "no-match",
              format: "traefik-json",
              detectedFormat: "geometrikks-json",
            },
          ],
        },
      },
      payload: {
        sources: [
          {
            kind: "file",
            label: "/logs/bad.log",
            serverName: "legacy",
            logFormat: "traefik-json",
            available: true,
            lastReadAt: "2026-12-06T18:20:00Z",
          },
          {
            kind: "file",
            label: "/logs/missing.log",
            serverName: "legacy",
            available: false,
            reason: "missing",
            lastReadAt: "2026-12-06T17:00:00Z",
          },
        ],
      },
    })

    const view = resolveIngestionView(baseInput({ instances: makeInstancesResponse([legacy]) }))

    expect(view.counters.parsedLines).toBe(1200)
    expect(view.counters.processed).toBeUndefined()
    expect(view.counters.skipped).toBeUndefined()
    expect(view.counters.ignored).toBeUndefined()
    // Unavailable wins over format rejection at the row state level.
    expect(view.state.label).toBe("Running, log file missing")
    expect(view.accessFiles[0]).toMatchObject({
      sizeBytes: null,
      modifiedAt: "2026-12-06T18:20:00Z",
      rejectionReason: "no-match",
      rejectionText: "traefik-json rejected, looks like geometrikks-json",
    })
    // Unavailable file must not expose stale lastReadAt.
    expect(view.accessFiles[1]).toMatchObject({
      available: false,
      unavailableLabel: "missing",
      sizeBytes: null,
      modifiedAt: null,
    })
  })

  it("shows amber Not checking in (not Disabled) when all access agents are offline", () => {
    const silent = makeInstance({
      instanceName: "edge-01",
      checkingIn: false,
      status: "critical",
      problems: [
        {
          id: "instance-not-checking-in",
          severity: "critical",
          summary: "edge-01 stopped checking in.",
        },
      ],
    })
    const instances = makeInstancesResponse([silent])
    const view = resolveIngestionView(baseInput({ instances }))

    expect(view.mode).toBe("delegated")
    expect(view.state.tone).toBe("amber")
    expect(view.state.label).toBe("Not checking in")
    expect(view.counts).toBe(false)
    expect(view.showCounters).toBe(false)
    expect(view.fact).toEqual({ kind: "text", text: "edge-01 stopped checking in" })
    expect(view.end).toBe("via edge-01")
    expect(view.caption).toEqual({
      kind: "text",
      text: "Last reported by edge-01 before it stopped checking in",
    })
    expect(view.accessFiles).toHaveLength(1)
    expect(view.accessFiles[0].live).toBe(false)

    // Verdict coupling: overallState is Attention and boardVerdict stays Attention (not Degraded).
    const overall = overallState(
      HEAD_HEALTH_DISABLED,
      false,
      agentsNeedingAttention(instances).length,
    )
    const verdict = boardVerdict(overall, [
      { id: "ingestion", tone: view.state.tone, counts: view.counts },
    ])
    expect(overall.label).toBe("Attention")
    expect(verdict.label).toBe("Attention")
  })

  it("surfaces offline agent problem over a starting agent and handles 1 live + 1 offline captions cleanly", () => {
    const starting = makeInstance({
      instanceName: "edge-01",
      health: {
        ...makeInstance().health!,
        ingestion: {
          ...makeInstance().health!.ingestion,
          running: false,
          status: "starting",
        },
      },
    })
    const offline = makeInstance({
      instanceName: "edge-02",
      checkingIn: false,
      status: "critical",
    })

    const startingAndOffline = resolveIngestionView(
      baseInput({ instances: makeInstancesResponse([starting, offline]) }),
    )
    expect(startingAndOffline.state.tone).toBe("amber")
    expect(startingAndOffline.state.label).toBe("Starting, 1 agent not checking in")
    expect(startingAndOffline.end).toBe("2 agents")
    expect(startingAndOffline.caption).toEqual({
      kind: "text",
      text: "Counters from edge-01 only. 1 agent is not checking in.",
    })

    const liveAndOffline = resolveIngestionView(
      baseInput({
        instances: makeInstancesResponse([makeInstance({ instanceName: "edge-01" }), offline]),
      }),
    )
    expect(liveAndOffline.state.tone).toBe("amber")
    expect(liveAndOffline.state.label).toBe("Running, 1 agent not checking in")
    expect(liveAndOffline.end).toBe("2 agents")
    expect(liveAndOffline.fact).toMatchObject({ kind: "live", sourcesPrefix: "2 sources · " })
    expect(liveAndOffline.caption).toEqual({
      kind: "text",
      text: "Counters from edge-01 only. 1 agent is not checking in.",
    })
  })

  it("handles mixed readable and unreadable-health checking-in agents without an orphaned counter caption", () => {
    const healthy = makeInstance({ instanceName: "edge-01" })
    const unreadable = makeInstance({
      instanceName: "future-agent",
      health: null,
      payload: {
        sources: [
          { kind: "file", label: "/logs/missing.log", available: false, reason: "missing" },
        ],
      },
    })
    const view = resolveIngestionView(
      baseInput({ instances: makeInstancesResponse([healthy, unreadable]) }),
    )

    expect(view.state.tone).toBe("amber")
    expect(view.state.label).toBe("Running, log file missing")
    expect(view.showCounters).toBe(false)
    expect(view.caption).toEqual({
      kind: "text",
      text: "Reported by 2 agents. 1 agent's health report could not be read.",
    })
    expect(view.fact).toMatchObject({ kind: "live", sourcesPrefix: "1 of 2 sources missing · " })

    const unreadableHealthy = makeInstance({
      instanceName: "future-agent",
      health: null,
      payload: {
        sources: [{ kind: "file", label: "/logs/ok.log", available: true }],
      },
    })
    const view2 = resolveIngestionView(
      baseInput({ instances: makeInstancesResponse([healthy, unreadableHealthy]) }),
    )
    expect(view2.state.tone).toBe("amber")
    expect(view2.state.label).toBe("Running, health report unreadable")
    expect(view2.showCounters).toBe(false)
  })

  it("handles starting-only vs mixed running + starting agents", () => {
    const starting = makeInstance({
      instanceName: "edge-01",
      health: {
        ...makeInstance().health!,
        ingestion: {
          ...makeInstance().health!.ingestion,
          running: false,
          status: "starting",
        },
      },
    })
    const onlyStarting = resolveIngestionView(
      baseInput({ instances: makeInstancesResponse([starting]) }),
    )
    expect(onlyStarting.state.tone).toBe("muted")
    expect(onlyStarting.state.label).toBe("Starting")

    const mixed = resolveIngestionView(
      baseInput({
        instances: makeInstancesResponse([makeInstance({ instanceName: "edge-02" }), starting]),
      }),
    )
    expect(mixed.state.tone).toBe("emerald")
    expect(mixed.state.label).toBe("Running")
    expect(mixed.state.detail).toBe("1 other agent still starting.")
  })

  it("handles a checking-in agent with unreadable null health and reported sources", () => {
    const unreadable = makeInstance({
      instanceName: "future-agent",
      health: null,
      payload: {
        sources: [{ kind: "file", label: "/logs/access.log", available: true }],
      },
    })
    const view = resolveIngestionView(baseInput({ instances: makeInstancesResponse([unreadable]) }))

    expect(view.mode).toBe("delegated")
    expect(view.state.tone).toBe("muted")
    expect(view.state.label).toBe("Unknown")
    expect(view.showCounters).toBe(false)
    expect(view.accessFiles).toHaveLength(1)
  })

  it("keeps access Disabled for error-only agents while surfacing their error sources and labeling separate owners", () => {
    const errorOnly = makeInstance({
      instanceName: "edge-err",
      health: {
        ...makeInstance().health!,
        ingestion: {
          ...makeInstance().health!.ingestion,
          running: false,
          status: "disabled",
        },
      },
      payload: {
        sources: [],
        errorSources: [
          {
            path: "/var/log/nginx/error.log",
            available: true,
            linesRead: 15,
            skippedLines: 1,
          },
        ],
        errorIgnoredLines: 3,
        errorDroppedLines: 0,
      },
    })

    const errorOnlyView = resolveIngestionView(
      baseInput({ instances: makeInstancesResponse([errorOnly]) }),
    )
    expect(errorOnlyView.state.label).toBe("Disabled")
    expect(errorOnlyView.showAccessSources).toBe(false)
    expect(errorOnlyView.errorSources).toHaveLength(1)
    expect(errorOnlyView.errorSources[0].instanceName).toBe("edge-err")
    expect(errorOnlyView.agentsLink).toEqual({
      to: "/settings/agents",
      label: "Open Agents",
      search: { instance: "edge-err" },
    })

    // 1 access agent + 1 separate error-only agent: error row labels edge-err and link omits instance.
    const splitView = resolveIngestionView(
      baseInput({
        instances: makeInstancesResponse([makeInstance({ instanceName: "edge-01" }), errorOnly]),
      }),
    )
    expect(splitView.errorSources[0].instanceName).toBe("edge-err")
    expect(splitView.agentsLink).toEqual({ to: "/settings/agents", label: "Open Agents" })

    // Local head error source + agent error source: head row uses head.instanceName and omits deep link.
    const mixedErrorView = resolveIngestionView(
      baseInput({
        stats: {
          ...EMPTY_STATS,
          errorSources: [
            {
              name: "/head/error.log",
              available: true,
              reason: null,
              linesRead: 5,
              skippedLines: 0,
            },
          ],
          errorIgnoredLines: 1,
          errorDroppedLines: 0,
        },
        instances: makeInstancesResponse([errorOnly], "my-head"),
      }),
    )
    expect(mixedErrorView.errorSources.map((s) => [s.instanceName, s.path])).toEqual([
      ["my-head", "/head/error.log"],
      ["edge-err", "/var/log/nginx/error.log"],
    ])
    expect(mixedErrorView.agentsLink).toEqual({ to: "/settings/agents", label: "Open Agents" })
  })

  it("carries kind for local and agent Loki error sources and defaults omitted kind to file", () => {
    const lokiAgent = makeInstance({
      instanceName: "edge-loki",
      health: {
        ...makeInstance().health!,
        ingestion: { ...makeInstance().health!.ingestion, running: false, status: "disabled" },
      },
      payload: {
        sources: [],
        errorSources: [
          {
            path: '{job="caddy"} != "http.log.access"',
            kind: "loki",
            available: false,
            reason: "rejected",
            linesRead: 4,
            skippedLines: 1,
            sizeBytes: null,
          },
          {
            path: "/var/log/nginx/legacy-error.log",
            available: true,
            linesRead: 2,
            skippedLines: 0,
          },
        ],
      },
    })

    const delegated = resolveIngestionView(
      baseInput({
        stats: {
          ...EMPTY_STATS,
          errorSources: [
            {
              name: '{job="nginx", stream="stderr"}',
              kind: "loki",
              available: true,
              reason: null,
              linesRead: 7,
              skippedLines: 0,
              sizeBytes: null,
            },
          ],
        },
        instances: makeInstancesResponse([lokiAgent], "my-head"),
      }),
    )
    expect(delegated.errorSources.map((s) => [s.kind, s.path, s.instanceName])).toEqual([
      ["loki", '{job="nginx", stream="stderr"}', "my-head"],
      ["loki", '{job="caddy"} != "http.log.access"', "edge-loki"],
      ["file", "/var/log/nginx/legacy-error.log", "edge-loki"],
    ])

    const local = resolveIngestionView(
      baseInput({
        health: {
          ...HEAD_HEALTH_DISABLED,
          ingestion: { ...HEAD_HEALTH_DISABLED.ingestion, status: "running", running: true },
        },
        stats: {
          ...EMPTY_STATS,
          errorSources: [
            {
              name: '{job="traefik"}',
              kind: "loki",
              available: false,
              reason: "unreachable",
              linesRead: 0,
              skippedLines: 0,
              sizeBytes: null,
            },
          ],
        },
      }),
    )
    expect(local.errorSources).toEqual([
      expect.objectContaining({
        kind: "loki",
        path: '{job="traefik"}',
        available: false,
        reason: "unreachable",
      }),
    ])
  })
})

describe("agentSidebarIngestion", () => {
  it("returns inactive on error or initial loading, never none", () => {
    expect(
      agentSidebarIngestion(makeInstancesResponse([makeInstance()]), {
        isError: true,
        isLoading: false,
      }),
    ).toBe("inactive")
    expect(agentSidebarIngestion(undefined, { isError: false, isLoading: true })).toBe("inactive")
  })

  it("returns none when no access agents exist and running when any access agent is running", () => {
    expect(
      agentSidebarIngestion(makeInstancesResponse([]), { isError: false, isLoading: false }),
    ).toBe("none")
    expect(
      agentSidebarIngestion(makeInstancesResponse([makeInstance()]), {
        isError: false,
        isLoading: false,
      }),
    ).toBe("running")
  })

  it("returns inactive when all access agents are starting, stopped, or offline", () => {
    const starting = makeInstance({
      health: {
        ...makeInstance().health!,
        ingestion: { ...makeInstance().health!.ingestion, running: false, status: "starting" },
      },
    })
    const offline = makeInstance({ checkingIn: false })
    expect(
      agentSidebarIngestion(makeInstancesResponse([starting]), {
        isError: false,
        isLoading: false,
      }),
    ).toBe("inactive")
    expect(
      agentSidebarIngestion(makeInstancesResponse([offline]), { isError: false, isLoading: false }),
    ).toBe("inactive")
    // Attention still wins in sidebarIngestionVariant whenever an agent needs attention.
    expect(
      sidebarIngestionVariant(HEAD_HEALTH_DISABLED, false, 1, {
        agentIngestion: agentSidebarIngestion(makeInstancesResponse([offline]), {
          isError: false,
          isLoading: false,
        }),
      }),
    ).toBe("attention")
  })
})
