import type { Page } from "@playwright/test"
import type { AccessLog } from "../../resources/lib/api"
import type {
  AbuseIpdbStatusResponse,
  ApiKeyView,
  CrowdSecStatsResponse,
  CrowdSecStatusResponse,
  DropListsResponse,
  IpProfileResponse,
} from "../../resources/generated/api/types.gen"

export function accessLog(
  overrides: Partial<AccessLog> & Pick<AccessLog, "id" | "ipAddress" | "url">,
): AccessLog {
  return {
    timestamp: "2026-08-16T12:00:00Z",
    remoteUser: null,
    method: "GET",
    httpVersion: "HTTP/2",
    statusCode: 200,
    bytesSent: 100,
    referrer: null,
    userAgent: null,
    requestTime: 10,
    upstreamResponseTime: null,
    host: "example.com",
    server: null,
    logFormat: null,
    connection: null,
    countryCode: "NO",
    countryName: "Norway",
    city: "Oslo",
    autonomousSystemNumber: null,
    autonomousSystemOrganization: null,
    ...overrides,
  }
}

export function apiKey(name: string): ApiKeyView {
  return {
    id: "k1",
    name,
    scope: "read",
    displayPrefix: "gmk_test",
    createdAt: new Date().toISOString(),
    createdBy: "admin",
    expired: false,
    expiresAt: null,
    lastUsedAt: null,
    lastUsedIp: null,
  }
}

export function ipProfile(
  ipAddress: string,
  overrides: Partial<IpProfileResponse> = {},
): IpProfileResponse {
  return {
    asn: 64496,
    asnCategory: "hosting",
    asnOrganization: "Example Net",
    avgRequestTime: 1,
    distinctPaths: 1,
    endDate: "2026-11-08T00:00:00Z",
    errorRate: 0,
    firstSeen: "2026-11-07T00:00:00Z",
    granularity: "hourly",
    hosts: [],
    ipAddress,
    lastSeen: "2026-11-07T01:00:00Z",
    malformedRequests: 0,
    p95RequestTime: 1,
    paths: [],
    peak: null,
    proxyErrors: [],
    series: [],
    startDate: "2026-11-01T00:00:00Z",
    status2xx: 1,
    status3xx: 0,
    status4xx: 0,
    status5xx: 0,
    timedRequests: 1,
    totalBytes: 1,
    totalErrorLines: 0,
    totalRequests: 1,
    userAgents: [],
    ...overrides,
  }
}

export function crowdsecStatus(page: Page, overrides: Partial<CrowdSecStatusResponse> = {}) {
  const json: CrowdSecStatusResponse = {
    enabled: true,
    writeEnabled: false,
    lapiReachable: true,
    liveUpdates: false,
    ...overrides,
  }
  return page.route("**/api/v1/crowdsec/status", (route) => route.fulfill({ json }))
}

export function abuseIpdbStatus(page: Page, overrides: Partial<AbuseIpdbStatusResponse> = {}) {
  const json: AbuseIpdbStatusResponse = {
    enabled: false,
    reportingEnabled: false,
    blacklistEnabled: false,
    reports: null,
    checks: null,
    ...overrides,
  }
  return page.route("**/api/v1/abuseipdb/status", (route) => route.fulfill({ json }))
}

export function emptyDecisionStats(page: Page) {
  const json: CrowdSecStatsResponse = {
    total: 0,
    byOrigin: [],
    topScenarios: [],
    split: { bans: 0, ranges: 0, captchas: 0, other: 0 },
    expiringSoon: 0,
    expiringSoonHours: 4,
  }
  return page.route("**/api/v1/crowdsec/stats**", (route) => route.fulfill({ json }))
}

export async function dropListing(page: Page, cidr: string, sblId: string) {
  const updatedAt = "2026-11-08T06:00:00Z"
  await page.route("**/api/v1/system/about", async (route) => {
    const about = await (await route.fetch()).json()
    about.dropLists = { ...about.dropLists, enabled: true, loaded: true, updatedAt }
    return route.fulfill({ json: about })
  })
  await page.route("**/api/v1/drop/lists*", (route) =>
    route.fulfill({
      json: {
        enabled: true,
        loaded: true,
        stale: false,
        updatedAt,
        copyright: null,
        feeds: [],
        asns: [],
        networks: [{ cidr, sblId }],
      } satisfies DropListsResponse,
    }),
  )
}
