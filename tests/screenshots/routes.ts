import type { BrowserContext, Page, Route } from "@playwright/test"
import type { CapturePlan } from "./scenes"

/** Esri World Imagery, which only the satellite scene and the clips load. */
export const ESRI_TILE_HOST = "ibasemaps-api.arcgis.com"

/** 30-minute per-minute series for the Live traffic sidebar card; the screenshot server runs
 *  shorter than RollingCounter's 5-minute warm-up, so without this the card stays hidden. */
const SIDEBAR_TRAFFIC_PER_MINUTE = [
  31, 35, 33, 38, 42, 39, 36, 44, 48, 45, 41, 38, 43, 49, 54, 51, 46, 42, 47, 52, 49, 44, 40, 45,
  48, 42, 46, 41, 47, 44,
]
const SIDEBAR_TRAFFIC_5M = SIDEBAR_TRAFFIC_PER_MINUTE.slice(-5).reduce((sum, n) => sum + n, 0)

const ABUSEIPDB_API = "/api/v1/abuseipdb/"
/** The AbuseIPDB endpoints that only read the database. */
const ABUSEIPDB_LOCAL_READS = new Set([
  `${ABUSEIPDB_API}reports/history`,
  `${ABUSEIPDB_API}reported-ips`,
])

export type StoredReport = {
  id: string
  ipAddress: string
  categories: number[]
  comment: string
  attackTime: string
  status: "sent"
  reportedAt: string
  abuseConfidenceScore: number | null
  reporterKind: "user"
  reporterName: string
}

type HistoryPage = { items: StoredReport[]; total: number; limit: number; offset: number }

/** Reports the browser accepted in place of AbuseIPDB during a clip; newest first. */
export class SentReports {
  readonly reports: StoredReport[] = []

  /** `allowed` are the clip's attackers; a report about anyone else is refused, as without a stub. */
  constructor(private readonly allowed: readonly string[]) {}

  accepts(ips: readonly string[]): boolean {
    return ips.length > 0 && ips.every((ip) => this.allowed.includes(ip))
  }

  add(report: StoredReport): void {
    this.reports.unshift(report)
  }

  clear(): void {
    this.reports.length = 0
  }
}

/** The app's report history with the browser's sent reports first, filtered by `q` as the app filters by IP. */
export function mergeHistory(
  sent: readonly StoredReport[],
  page: HistoryPage,
  q: string | null,
): HistoryPage {
  const matching = sent.filter((report) => !q || report.ipAddress.includes(q))
  return { ...page, items: [...matching, ...page.items], total: page.total + matching.length }
}

type ReportInput = {
  reports: { ipAddress: string; categories: number[]; comment: string; attackTime: string }[]
}

function fulfillJson(route: Route, json: unknown): Promise<void> {
  return route.fulfill({ json })
}

/**
 * The app runs without an AbuseIPDB key, so the answers that need one come from the plan, and the
 * local reads go to the app. A report never leaves the browser: without `sent` it is refused, with
 * it the browser answers as AbuseIPDB would have and remembers the report.
 */
async function answerAbuseIpdb(
  route: Route,
  plan: CapturePlan,
  appOrigin: string,
  sent?: SentReports,
): Promise<boolean> {
  const request = route.request()
  const { pathname, searchParams } = new URL(request.url())
  const answers = plan.abuseipdb
  if (request.method() === "POST" && pathname === `${ABUSEIPDB_API}reports` && sent) {
    const input = request.postDataJSON() as ReportInput
    if (!sent.accepts(input.reports.map((report) => report.ipAddress))) return false
    const reportedAt = new Date().toISOString()
    const results = input.reports.map((report) => {
      const check = answers.checks[report.ipAddress] as
        | { abuseConfidenceScore?: number }
        | undefined
      const score = check?.abuseConfidenceScore ?? null
      sent.add({
        id: crypto.randomUUID(),
        ipAddress: report.ipAddress,
        categories: report.categories,
        comment: report.comment,
        attackTime: report.attackTime,
        status: "sent",
        reportedAt,
        abuseConfidenceScore: score,
        reporterKind: "user",
        reporterName: process.env.SHOTS_ADMIN_USER ?? "admin",
      })
      return {
        ipAddress: report.ipAddress,
        status: "reported",
        abuseConfidenceScore: score,
        reportedAt,
        error: null,
      }
    })
    await fulfillJson(route, { results })
    return true
  }
  if (request.method() !== "GET") return false
  if (ABUSEIPDB_LOCAL_READS.has(pathname)) {
    if (!sent?.reports.length) {
      await route.continue()
      return true
    }
    const response = await route.fetch()
    const json = await response.json()
    if (pathname === `${ABUSEIPDB_API}reports/history`) {
      await fulfillJson(
        route,
        mergeHistory(sent.reports, json as HistoryPage, searchParams.get("q")),
      )
    } else {
      const seen = new Set(sent.reports.map((report) => report.ipAddress))
      const earlier = (json as { ipAddress: string }[]).filter((row) => !seen.has(row.ipAddress))
      const latest = [...seen].map((ip) => {
        const report = sent.reports.find((entry) => entry.ipAddress === ip)!
        return { ipAddress: ip, reportedAt: report.reportedAt, status: report.status }
      })
      await fulfillJson(route, [...latest, ...earlier])
    }
    return true
  }
  const ip = searchParams.get("ipAddress") ?? ""
  let json: unknown
  if (pathname === `${ABUSEIPDB_API}status`) json = answers.status
  else if (pathname === `${ABUSEIPDB_API}blacklist`) json = answers.blacklist
  else if (pathname === `${ABUSEIPDB_API}check` && ip in answers.checks) json = answers.checks[ip]
  else if (pathname === `${ABUSEIPDB_API}reports`) {
    // The app refuses a documentation address here, so the list comes from the history the Reports tab reads.
    const history = await route
      .fetch({
        url: `${appOrigin}${ABUSEIPDB_API}reports/history?pageSize=100&q=${encodeURIComponent(ip)}`,
      })
      .catch(() => null)
    if (!history?.ok()) return false
    const { items } = (await history.json()) as { items: StoredReport[] }
    const mine = (sent?.reports ?? []).filter((report) => report.ipAddress === ip)
    json = [...mine, ...items.filter((report) => report.ipAddress === ip)]
  } else return false
  await fulfillJson(route, json)
  return true
}

export type RouteOptions = {
  /** Lets the browser load Esri imagery; the satellite scene and the clips. */
  esri?: boolean
  /** The demo server has no AbuseIPDB key. Use its status for bans outside the check fixtures. */
  crowdsecOnly?: boolean
  /** Accept AbuseIPDB reports in the browser and remember them, for the attack clip. */
  sent?: SentReports
}

/** Guards every request the page makes and answers the ones the run fakes. Returns what was refused. */
export async function installRoutes(
  context: BrowserContext,
  plan: CapturePlan,
  opts: RouteOptions = {},
): Promise<string[]> {
  const appOrigin = new URL(plan.baseUrl).origin
  /** The app and the CARTO basemap; anything else the page asks for is refused and reported. */
  const allowed = (url: URL) =>
    url.origin === appOrigin ||
    url.protocol === "data:" ||
    url.protocol === "blob:" ||
    /(^|\.)cartocdn\.com$/i.test(url.hostname) ||
    (opts.esri === true && url.hostname === ESRI_TILE_HOST)
  const refused: string[] = []
  await context.route(
    (url) => !allowed(url),
    (route) => {
      refused.push(
        route
          .request()
          .url()
          .replace(/([?&]token=)[^&]*/, "$1***"),
      )
      return route.abort("blockedbyclient")
    },
  )
  await context.route(
    (url) => url.origin === appOrigin && url.pathname.startsWith(ABUSEIPDB_API),
    async (route) => {
      const request = route.request()
      if (
        opts.crowdsecOnly &&
        request.method() === "GET" &&
        new URL(request.url()).pathname === `${ABUSEIPDB_API}status`
      ) {
        await route.continue()
        return
      }
      if (!opts.crowdsecOnly && (await answerAbuseIpdb(route, plan, appOrigin, opts.sent))) return
      refused.push(`${route.request().method()} ${route.request().url()}`)
      await route.abort("blockedbyclient")
    },
  )
  await context.route(
    (url) => url.origin === appOrigin && url.pathname === "/api/v1/analytics/flagged-traffic",
    (route) => route.fulfill({ json: plan.abuseipdb.flaggedTraffic }),
  )
  await context.route(
    (url) => url.origin === appOrigin && url.pathname === "/api/v1/instances",
    async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue()
        return
      }
      const response = await route.fetch()
      if (!response.ok()) {
        await route.fulfill({ response })
        return
      }
      const json = (await response.json()) as {
        checkedAt?: string
        instances?: Array<{
          checkingIn?: boolean
          payload?: {
            written5M?: number | null
            writtenPerMinute?: number[] | null
            writtenPerMinuteUntil?: string | null
          } | null
        }>
      }
      const checkedAtMs = Date.parse(json.checkedAt ?? "")
      const minuteMs =
        Math.floor((Number.isNaN(checkedAtMs) ? Date.now() : checkedAtMs) / 60_000) * 60_000
      const until = new Date(minuteMs).toISOString()
      for (const instance of json.instances ?? []) {
        if (instance.checkingIn && instance.payload) {
          instance.payload.written5M = SIDEBAR_TRAFFIC_5M
          instance.payload.writtenPerMinute = SIDEBAR_TRAFFIC_PER_MINUTE
          instance.payload.writtenPerMinuteUntil = until
        }
      }
      await route.fulfill({ response, json })
    },
  )
  await context.route("**/api/v1/reports/abuse-contact*", (route) => {
    const ip = new URL(route.request().url()).searchParams.get("ipAddress") ?? ""
    return route.fulfill({
      json: {
        query: ip,
        kind: "ip",
        registry: "rdap.example.net",
        rdapUrl: `https://rdap.example.net/ip/${ip}`,
        name: "FICTIONAL-EXAMPLE-NET",
        handle: "NET-FICTIONAL-1",
        startAddress: null,
        endAddress: null,
        cidrs: [],
        country: null,
        abuseEmails: ["abuse@example.net"],
        abuseName: "Fictional Example Hosting abuse desk",
      },
    })
  })
  return refused
}

export async function login(page: Page): Promise<void> {
  const response = await page.request.post("/api/v1/auth/login", {
    data: { username: process.env.SHOTS_ADMIN_USER, password: process.env.SHOTS_ADMIN_PASSWORD },
  })
  if (!response.ok()) throw new Error(`login answered ${response.status()}`)
}
