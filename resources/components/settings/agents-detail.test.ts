import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vite-plus/test"
import type { HealthResponse, InstanceView } from "@/generated/api/types.gen"
import { ServerLocationsList, SourcesList } from "./agents-detail"

const NOW = Date.parse("2026-10-17T10:00:30+00:00")

function makeHealth(
  ingestionStatus: HealthResponse["ingestion"]["status"] = "running",
): HealthResponse {
  return {
    status: "healthy",
    startedAt: "2026-10-17T08:00:00+00:00",
    timestamp: "2026-10-17T10:00:00+00:00",
    ingestion: {
      running: ingestionStatus === "running",
      status: ingestionStatus,
      parsedLines: 0,
      pendingRecords: 0,
      missingFiles: [],
      lastRecordAt: null,
    },
    database: { reachable: true, servicesActive: true },
    geoip: { available: true, dbBuildDate: null },
    crowdsec: { enabled: false, lapiReachable: null },
  }
}

function makeInstance(overrides: Partial<InstanceView> = {}): InstanceView {
  return {
    instanceName: "edge-err",
    mode: "agent",
    appVersion: "0.27.0",
    schemaRevision: "7c1e9a",
    bootId: "boot-edge",
    startedAt: "2026-10-17T08:00:00+00:00",
    lastSeen: "2026-10-17T10:00:00+00:00",
    isSelf: false,
    checkingIn: true,
    status: "ok",
    problems: [],
    payload: null,
    health: null,
    serverLocations: [],
    ...overrides,
  }
}

describe("SourcesList", () => {
  it("shows empty copy when neither access nor error sources are reported", () => {
    const html = renderToStaticMarkup(
      createElement(SourcesList, { instance: makeInstance({ payload: {} }), now: NOW }),
    )
    expect(html).toContain("No log sources reported.")
  })

  it("renders error log sources with badge, counts, unavailable reason and service totals", () => {
    const html = renderToStaticMarkup(
      createElement(SourcesList, {
        instance: makeInstance({
          health: makeHealth("disabled"),
          payload: {
            sources: [],
            errorSources: [
              {
                path: "/var/log/nginx/error.log",
                logFormat: "nginx",
                serverName: "edge-01",
                available: true,
                reason: null,
                linesRead: 12,
                skippedLines: 3,
              },
              {
                path: "/var/log/nginx/missing-error.log",
                logFormat: "nginx",
                serverName: "edge-02",
                available: false,
                reason: "missing",
                linesRead: 0,
                skippedLines: 0,
              },
            ],
            errorIgnoredLines: 4,
            errorDroppedLines: 1,
          },
        }),
        now: NOW,
      }),
    )
    expect(html).not.toContain("No log sources reported.")
    expect(html).toContain("/var/log/nginx/error.log")
    expect(html).toContain("Error log")
    expect(html).toContain("nginx · server edge-01 · 12 lines read · 3 skipped")
    expect(html).toContain("/var/log/nginx/missing-error.log")
    expect(html).toContain(" · missing</span>")
    expect(html).toContain("4 entries ignored by LOGPARSER_IGNORE_IPS")
    expect(html).toContain("1 entry lost to failed database writes")
    expect(html).not.toContain("Last read")
  })

  it("renders access and error sources together in one list", () => {
    const html = renderToStaticMarkup(
      createElement(SourcesList, {
        instance: makeInstance({
          health: makeHealth("running"),
          payload: {
            sources: [
              {
                kind: "file",
                label: "/var/log/nginx/access.log",
                serverName: "edge-01",
                logFormat: "geometrikks-json",
                available: true,
                parsedLines: 25,
              },
            ],
            errorSources: [
              {
                path: "/var/log/nginx/error.log",
                logFormat: "nginx",
                serverName: "edge-01",
                available: true,
                linesRead: 1,
                skippedLines: 0,
              },
            ],
          },
        }),
        now: NOW,
      }),
    )
    expect(html).toContain("/var/log/nginx/access.log")
    expect(html).toContain("25 lines")
    expect(html).toContain("Last read")
    expect(html).toContain("/var/log/nginx/error.log")
    expect(html).toContain("1 line read")
  })

  it("renders a Loki badge and Loki error state for Loki error log sources", () => {
    const html = renderToStaticMarkup(
      createElement(SourcesList, {
        instance: makeInstance({
          health: makeHealth("disabled"),
          payload: {
            sources: [],
            errorSources: [
              {
                path: '{job="caddy", container="caddy"} != "http.log.access"',
                kind: "loki",
                logFormat: "caddy-json",
                serverName: "edge-01",
                available: false,
                reason: "rejected",
                linesRead: 0,
                skippedLines: 0,
              },
            ],
          },
        }),
        now: NOW,
      }),
    )
    expect(html).toContain("Error log")
    expect(html).toContain(">Loki<")
    expect(html).toContain("caddy-json")
    expect(html).toContain("rejected by Loki")
  })
})

describe("ServerLocationsList", () => {
  it("explains empty locations on an error-only instance", () => {
    const errorOnly = makeInstance({
      health: makeHealth("disabled"),
      payload: {
        sources: [],
        errorSources: [{ path: "/var/log/nginx/error.log", available: true }],
      },
    })
    const html = renderToStaticMarkup(
      createElement(ServerLocationsList, { instance: errorOnly, now: NOW }),
    )
    expect(html).toContain("Error-only instances don&#x27;t record map locations.")

    const normalHtml = renderToStaticMarkup(
      createElement(ServerLocationsList, {
        instance: makeInstance({ health: makeHealth("running"), payload: {} }),
        now: NOW,
      }),
    )
    expect(normalHtml).toContain("No location recorded for its servers yet.")
  })
})
