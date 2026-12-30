import { describe, expect, it } from "vite-plus/test"
import type { AboutResponse } from "@/generated/api/types.gen"
import {
  aboutDetailsText,
  abuseipdbBlacklistStatus,
  abuseipdbBlacklistSummary,
  buildDateLabel,
  databaseSummary,
  dropListsStatus,
  dropListsSummary,
  geoipSummary,
  migrationStatus,
  runtimeLabel,
  runtimeSummary,
  shortPostgresVersion,
  splitPath,
  startsOpen,
} from "./about-logic"
import { formatTs } from "@/lib/datetime"

function makeAbout(overrides: Partial<AboutResponse> = {}): AboutResponse {
  return {
    app: {
      name: "GeoMetrikks",
      version: "0.22.0",
      commit: "391c3265e1f0a7d2b9c4e5f6a7b8c9d0e1f2a3b4",
      container: true,
      imageTag: null,
      environment: "production",
      startedAt: "2026-10-28T08:00:00Z",
      changelogDigest: null,
    },
    runtime: { pythonVersion: "3.13.16", litestarVersion: "2.25.0", apschedulerVersion: "3.11.3" },
    database: {
      postgresVersion: "18.6 (Ubuntu 18.6-1.pgdg22.04+2)",
      timescaledbVersion: "2.30.2",
      postgisVersion: "3.6.4",
      migrationRevision: "a41d7e6c2b95",
      migrationName: "add auth_sessions",
      migrationHead: "a41d7e6c2b95",
    },
    geoip: {
      available: true,
      ageDays: 7,
      buildDate: "2026-10-23T00:00:00Z",
      dbPath: "/app/data/geoip/GeoLite2-City.mmdb",
    },
    geoipAsn: {
      available: true,
      ageDays: 6,
      buildDate: "2026-10-24T00:00:00Z",
      dbPath: "/app/data/geoip/GeoLite2-ASN.mmdb",
    },
    asnClassification: {
      dataset: "bad-asn-list",
      entries: 722,
      license: "MIT",
      sourceUrl: "https://example.test/list",
    },
    links: {
      repository: "https://github.com/GilbN/geometrikks",
      issues: "https://github.com/GilbN/geometrikks/issues",
    },
    ...overrides,
  }
}

const database = makeAbout().database

describe("shortPostgresVersion", () => {
  it("keeps the release and drops the packaging string", () => {
    expect(shortPostgresVersion("18.6 (Ubuntu 18.6-1.pgdg22.04+2)")).toBe("18.6")
  })

  it("leaves a bare release alone", () => {
    expect(shortPostgresVersion("17.2")).toBe("17.2")
  })
})

describe("splitPath", () => {
  it("splits a path into the file name and its folder", () => {
    expect(splitPath("/app/data/geoip/GeoLite2-City.mmdb")).toEqual({
      fileName: "GeoLite2-City.mmdb",
      folder: "/app/data/geoip",
    })
  })

  it("has no folder for a bare file name", () => {
    expect(splitPath("GeoLite2-City.mmdb")).toEqual({
      fileName: "GeoLite2-City.mmdb",
      folder: null,
    })
  })

  it("keeps the root folder", () => {
    expect(splitPath("/GeoLite2-City.mmdb")).toEqual({
      fileName: "GeoLite2-City.mmdb",
      folder: "/",
    })
  })

  it("splits Windows paths", () => {
    expect(splitPath("C:\\geoip\\GeoLite2-City.mmdb")).toEqual({
      fileName: "GeoLite2-City.mmdb",
      folder: "C:\\geoip",
    })
  })
})

describe("buildDateLabel", () => {
  it("reads the build date in UTC so it matches the copied text", () => {
    expect(buildDateLabel("2026-10-23T00:00:00Z", "en-US")).toBe("10/23/2026")
    expect(aboutDetailsText(makeAbout())).toContain("City 2026-10-23")
  })

  it("says unknown without a date", () => {
    expect(buildDateLabel(null)).toBe("unknown")
  })
})

describe("runtimeLabel", () => {
  const app = makeAbout().app

  it("says container when the image tag matches the version or is missing", () => {
    expect(runtimeLabel(app, "v0.22.0")).toBe("container")
    expect(runtimeLabel({ ...app, imageTag: "v0.22.0" }, "v0.22.0")).toBe("container")
  })

  it("names a hand-picked image tag", () => {
    expect(runtimeLabel({ ...app, imageTag: "latest" }, "v0.22.0")).toBe("container: latest")
  })

  it("says host outside a container", () => {
    expect(runtimeLabel({ ...app, container: false }, "v0.22.0")).toBe("host")
  })
})

describe("migrationStatus", () => {
  it("is at head when the revision matches the build's", () => {
    expect(migrationStatus(database)).toBe("at-head")
  })

  it("differs when the revisions differ, whichever side is newer", () => {
    expect(migrationStatus({ ...database, migrationRevision: "9f1c2ab4d7e0" })).toBe("differs")
  })

  it("is unavailable without a revision", () => {
    expect(migrationStatus({ ...database, migrationRevision: null })).toBe("unavailable")
  })
})

describe("section summaries", () => {
  it("summarizes the runtime without a light", () => {
    expect(runtimeSummary(makeAbout().runtime)).toEqual({
      tone: null,
      text: "Python 3.13.16, Litestar 2.25.0",
    })
    expect(
      runtimeSummary({ pythonVersion: "3.13.16", litestarVersion: null, apschedulerVersion: null }),
    ).toEqual({
      tone: null,
      text: "Python 3.13.16",
    })
  })

  it("reports a connected database at head in green", () => {
    expect(databaseSummary(database)).toEqual({
      tone: "emerald",
      text: "Connected, migration at head",
    })
  })

  it("reports a migration that differs from the build in amber", () => {
    expect(databaseSummary({ ...database, migrationRevision: "9f1c2ab4d7e0" })).toEqual({
      tone: "amber",
      text: "Connected, migration differs",
    })
  })

  it("gives a missing migration revision a muted light and keeps the row closed", () => {
    const summary = databaseSummary({ ...database, migrationRevision: null, migrationName: null })
    expect(summary).toEqual({ tone: "muted", text: "Connected, migration unavailable" })
    expect(startsOpen(summary)).toBe(false)
  })

  it("reports an unreachable database in red", () => {
    expect(databaseSummary({ ...database, postgresVersion: null })).toEqual({
      tone: "red",
      text: "Unreachable",
    })
  })

  it("gives both GeoIP ages", () => {
    expect(geoipSummary(makeAbout())).toEqual({
      tone: "emerald",
      text: "City 7 days old, ASN 6 days old",
    })
  })

  it("takes the worse light of City and ASN", () => {
    const about = makeAbout()
    expect(geoipSummary({ ...about, geoip: { ...about.geoip, ageDays: 41 } }).tone).toBe("red")
    expect(geoipSummary({ ...about, geoipAsn: { ...about.geoipAsn, ageDays: 20 } }).tone).toBe(
      "amber",
    )
  })

  it("says when City and ASN are missing", () => {
    const about = makeAbout()
    expect(
      geoipSummary({
        geoip: { ...about.geoip, available: false },
        geoipAsn: { ...about.geoipAsn, available: false },
      }),
    ).toEqual({ tone: "red", text: "City not available, ASN not available" })
  })

  it("uses the singular for one day", () => {
    const about = makeAbout()
    expect(geoipSummary({ ...about, geoip: { ...about.geoip, ageDays: 1 } }).text).toBe(
      "City 1 day old, ASN 6 days old",
    )
  })

  it("opens rows with a red or amber light", () => {
    expect(startsOpen({ tone: "red", text: "" })).toBe(true)
    expect(startsOpen({ tone: "amber", text: "" })).toBe(true)
    expect(startsOpen({ tone: "emerald", text: "" })).toBe(false)
    expect(startsOpen({ tone: null, text: "" })).toBe(false)
  })
})

describe("abuseipdbBlacklistStatus", () => {
  const refreshedAt = "2026-11-15T12:00:00Z"
  const updatedAt = `Updated ${formatTs(refreshedAt, "hourly")}`
  const blacklist = {
    source: "download" as const,
    filePath: null,
    ipCount: 9_412,
    generatedAt: "2026-11-15T11:40:00Z",
    refreshedAt,
    lastAttemptAt: refreshedAt,
    lastAttemptFailed: false,
    expired: false,
  }

  it("is green with the update time while the list is current", () => {
    expect(abuseipdbBlacklistStatus(blacklist)).toEqual({ tone: "emerald", label: updatedAt })
    expect(abuseipdbBlacklistSummary(blacklist)).toEqual({ tone: "emerald", text: updatedAt })
  })

  it("turns amber and names the failure when the latest download failed", () => {
    const failing = { ...blacklist, lastAttemptAt: "2026-11-16T12:00:00Z", lastAttemptFailed: true }
    expect(abuseipdbBlacklistStatus(failing)).toEqual({ tone: "amber", label: updatedAt })
    expect(abuseipdbBlacklistSummary(failing)).toEqual({
      tone: "amber",
      text: `Download failed, updated ${formatTs(refreshedAt, "hourly")}`,
    })
  })

  it("turns red once the list expired", () => {
    expect(abuseipdbBlacklistStatus({ ...blacklist, expired: true })).toEqual({
      tone: "red",
      label: `Expired, updated ${formatTs(refreshedAt, "hourly")}`,
    })
    expect(
      abuseipdbBlacklistSummary({ ...blacklist, expired: true, lastAttemptFailed: true }),
    ).toEqual({
      tone: "red",
      text: `Expired, download failed, updated ${formatTs(refreshedAt, "hourly")}`,
    })
  })

  it("is grey before the first list and amber after a failed first download", () => {
    const empty = { ...blacklist, ipCount: 0, generatedAt: null, refreshedAt: null }
    expect(abuseipdbBlacklistStatus({ ...empty, lastAttemptAt: null })).toEqual({
      tone: "muted",
      label: "Not downloaded yet",
    })
    expect(abuseipdbBlacklistSummary({ ...empty, lastAttemptFailed: true })).toEqual({
      tone: "amber",
      text: "Not downloaded yet",
    })
    expect(
      abuseipdbBlacklistStatus({
        ...empty,
        source: "file",
        filePath: "/data/bl.txt",
        lastAttemptAt: null,
      }),
    ).toEqual({ tone: "muted", label: "Not read yet" })
  })
})

describe("dropListsStatus", () => {
  const dropLists = {
    enabled: true,
    loaded: true,
    stale: false,
    updatedAt: "2026-11-01T06:14:00Z",
    copyright: "(c) 2026 The Spamhaus Project SLU",
    termsUrl: "https://www.spamhaus.org/drop/terms/",
    feeds: [],
  }

  it("shows the update time in local time", () => {
    expect(dropListsStatus(dropLists)).toEqual({
      tone: "emerald",
      label: `Updated ${formatTs("2026-11-01T06:14:00Z", "hourly")}`,
    })
    expect(dropListsStatus({ ...dropLists, stale: true })).toEqual({
      tone: "amber",
      label: `Out of date, updated ${formatTs("2026-11-01T06:14:00Z", "hourly")}`,
    })
  })

  it("is grey before the first download and amber after a failed one", () => {
    const notLoaded = { ...dropLists, loaded: false, updatedAt: null }
    expect(dropListsStatus(notLoaded)).toEqual({ tone: "muted", label: "Not downloaded yet" })
    const failed = {
      ...notLoaded,
      feeds: [
        {
          feed: "v4",
          recordCount: null,
          upstreamTimestamp: null,
          fetchedAt: null,
          checkedAt: null,
          lastError: "HTTP 403",
        },
      ],
    }
    expect(dropListsStatus(failed)).toEqual({ tone: "amber", label: "Not downloaded yet" })
  })

  it("turns amber when a feed's latest download failed after the lists loaded", () => {
    const failing = {
      ...dropLists,
      feeds: [
        {
          feed: "v4",
          recordCount: 3,
          upstreamTimestamp: null,
          fetchedAt: "2026-11-01T06:14:00Z",
          checkedAt: "2026-11-01T06:14:00Z",
          lastError: null,
        },
        {
          feed: "asn",
          recordCount: 2,
          upstreamTimestamp: null,
          fetchedAt: "2026-10-31T06:14:00Z",
          checkedAt: "2026-11-01T06:14:00Z",
          lastError: "HTTP 403",
        },
      ],
    }
    expect(dropListsStatus(failing)).toEqual({
      tone: "amber",
      label: `Updated ${formatTs("2026-11-01T06:14:00Z", "hourly")}`,
    })
    const healthy = {
      ...failing,
      feeds: failing.feeds.map((feedView) => ({
        ...feedView,
        checkedAt: feedView.fetchedAt,
        lastError: null,
      })),
    }
    expect(dropListsStatus(healthy).tone).toBe("emerald")
  })
})

describe("aboutDetailsText", () => {
  it("puts the versions on six lines", () => {
    expect(aboutDetailsText(makeAbout())).toBe(
      [
        "GeoMetrikks v0.22.0 (commit 391c3265e1f0a7d2b9c4e5f6a7b8c9d0e1f2a3b4), container",
        "Python 3.13.16, Litestar 2.25.0, APScheduler 3.11.3",
        "PostgreSQL 18.6 (Ubuntu 18.6-1.pgdg22.04+2)",
        "TimescaleDB 2.30.2, PostGIS 3.6.4",
        "Migration a41d7e6c2b95 (at head)",
        "MaxMind · Unknown source · City 2026-10-23, ASN 2026-10-24",
      ].join("\n"),
    )
  })

  it("keeps the local version suffix the card hides", () => {
    const about = makeAbout()
    const text = aboutDetailsText({
      ...about,
      app: { ...about.app, version: "0.23.0.dev5+g05b43030f", container: false, commit: null },
    })
    expect(text.split("\n")[0]).toBe("GeoMetrikks v0.23.0-dev.5+g05b43030f, host")
  })

  it("covers an unreachable database and missing City and ASN files", () => {
    const about = makeAbout()
    const lines = aboutDetailsText({
      ...about,
      database: {
        postgresVersion: null,
        timescaledbVersion: null,
        postgisVersion: null,
        migrationRevision: null,
        migrationName: null,
        migrationHead: "a41d7e6c2b95",
      },
      geoip: { ...about.geoip, available: false, buildDate: null },
      geoipAsn: { ...about.geoipAsn, available: false, buildDate: null },
    }).split("\n")
    expect(lines.slice(2)).toEqual([
      "PostgreSQL unreachable",
      "TimescaleDB unavailable, PostGIS unavailable",
      "Migration unavailable",
      "MaxMind · Unknown source · City missing, ASN missing",
    ])
  })

  it("names the build's revision when the migration differs", () => {
    const about = makeAbout()
    const text = aboutDetailsText({
      ...about,
      database: { ...about.database, migrationRevision: "9f1c2ab4d7e0" },
    })
    expect(text.split("\n")[4]).toBe(
      "Migration 9f1c2ab4d7e0 (differs from this build, build ships a41d7e6c2b95)",
    )
  })
})

describe("dropListsSummary", () => {
  const dropLists = {
    enabled: true,
    loaded: true,
    stale: false,
    updatedAt: "2026-10-30T06:00:00Z",
    copyright: null,
    termsUrl: "https://www.spamhaus.org/drop/terms/",
    feeds: [
      {
        feed: "v4",
        recordCount: 3,
        upstreamTimestamp: null,
        fetchedAt: "2026-10-30T06:00:00Z",
        checkedAt: "2026-10-30T06:00:00Z",
        lastError: null,
      },
    ],
  }

  it("reads like the status when nothing failed", () => {
    expect(dropListsSummary(dropLists)).toEqual({
      tone: "emerald",
      text: dropListsStatus(dropLists).label,
    })
    expect(dropListsSummary({ ...dropLists, stale: true }).text).toMatch(/^Out of date, updated /)
    expect(dropListsSummary({ ...dropLists, loaded: false, updatedAt: null, feeds: [] })).toEqual({
      tone: "muted",
      text: "Not downloaded yet",
    })
  })

  it("names a download that failed after the lists loaded", () => {
    const failing = {
      ...dropLists,
      feeds: [
        ...dropLists.feeds,
        {
          feed: "asn",
          recordCount: 2,
          upstreamTimestamp: null,
          fetchedAt: "2026-10-30T06:00:00Z",
          checkedAt: "2026-11-01T06:00:00Z",
          lastError: "HTTP 403",
        },
      ],
    }
    const summary = dropListsSummary(failing)
    expect(summary.tone).toBe("amber")
    expect(summary.text).toMatch(/^Download failed, updated /)
  })
})
