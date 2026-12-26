/**
 * Plain-text and CSV renderings of an abuse report, written for a hosting
 * provider's abuse desk. All times are UTC. The backend has already removed
 * the operator's names, referrers, app credentials and manual ban reasons.
 */
import type {
  AbuseContactResponse,
  AbuseReportResponse,
  ReportAlertDto,
  ReportDecisionDto,
  ReportDropNetworkDto,
  ReportIpDto,
  ReportLineDto,
} from "@/generated/api/types.gen"
import { SIGNAL_THRESHOLDS } from "@/components/ip-inspector/signals"
import { canonicalIp } from "@/lib/abuseipdb"
import type { AbuseReportTarget } from "@/lib/api"
import { goDurationMs } from "@/lib/crowdsec-alerts"
import { sblRecordUrl } from "@/lib/drop-lists"

/** The API error envelope's detail, else the fallback. */
export function errorDetail(err: unknown, fallback: string): string {
  if (err && typeof err === "object" && "detail" in err && typeof err.detail === "string")
    return err.detail
  return fallback
}

/** CrowdSec scenarios named in the opening paragraph of an ASN report. */
const SUMMARY_SCENARIOS = 6
const MANUAL = "manual"

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

/** Prose wraps at the plain-text email width; tables and log lines do not. */
export const WRAP_WIDTH = 76

/** Greedy word wrap. Continuation lines start with `indent`; a word longer
 *  than the width keeps its own line rather than being split. */
export function wrap(text: string, indent = "", width = WRAP_WIDTH): string[] {
  const lines: string[] = []
  let line = ""
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const prefix = lines.length ? indent : ""
    if (line && prefix.length + line.length + 1 + word.length > width) {
      lines.push(prefix + line)
      line = word
    } else {
      line = line ? `${line} ${word}` : word
    }
  }
  if (line) lines.push((lines.length ? indent : "") + line)
  return lines
}

const bullet = (text: string) => wrap(`- ${text}`, "  ")

const count = (n: number) => n.toLocaleString("en-US")
const plural = (n: number, word: string, many = `${word}s`) =>
  `${count(n)} ${n === 1 ? word : many}`
const pct = (part: number, whole: number) => `${Math.round((part / whole) * 100)}%`

/** "2026-09-26 20:20:42" in UTC; unparseable input passes through. */
export function utc(iso: string, precision: "seconds" | "minutes" = "seconds"): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date
    .toISOString()
    .replace("T", " ")
    .slice(0, precision === "seconds" ? 19 : 16)
}

/** "[26/Sep/2026:20:20:42 +0000]", the timestamp of the combined log format. */
function clfTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return `[${iso}]`
  const pad = (n: number) => String(n).padStart(2, "0")
  return `[${pad(d.getUTCDate())}/${MONTHS[d.getUTCMonth()]}/${d.getUTCFullYear()}:${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} +0000]`
}

/** Control characters and Unicode line breaks as \xHH or \uHHHH, the way
 *  nginx escapes them. A client-sent newline in a path or user agent would
 *  otherwise forge report lines. */
// oxlint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f\u0085\u2028\u2029]/g
export const printable = (value: string) =>
  value.replace(CONTROL_CHARS, (c) => {
    const code = c.charCodeAt(0)
    return code > 0xff
      ? `\\u${code.toString(16).padStart(4, "0")}`
      : `\\x${code.toString(16).toUpperCase().padStart(2, "0")}`
  })

// Besides control characters, only quotes are escaped. nginx already stored
// its own \x escapes, and doubling their backslashes would change what the
// client sent.
const quoted = (value: string | null) =>
  value ? `"${printable(value).replace(/"/g, '\\"')}"` : '"-"'

/** One line in the combined log format, with the referrer withheld. */
export function logLine(ip: string, line: ReportLineDto): string {
  const request = [line.method ?? "-", line.url ?? "-", line.httpVersion].filter(Boolean).join(" ")
  return [
    ip,
    "- -",
    clfTime(line.timestamp),
    quoted(request),
    line.statusCode ?? "-",
    line.bytesSent ?? "-",
    '"-"',
    quoted(line.userAgent),
  ].join(" ")
}

export interface DecisionGroup {
  type: string
  /** The longest time left among the type's decisions, as Go prints it. */
  duration: string
  /** Distinct scenarios in first-seen order; "manual" for manual decisions. */
  scenarios: string[]
}

/** One entry per decision type. An IP holds a decision for every scenario
 *  it tripped, and repeat offences add more, so the raw list repeats. */
export function groupDecisions(decisions: ReportDecisionDto[]): DecisionGroup[] {
  const groups = new Map<string, DecisionGroup & { ms: number }>()
  for (const d of decisions) {
    const ms = goDurationMs(d.duration) ?? 0
    const group = groups.get(d.type) ?? { type: d.type, duration: d.duration, scenarios: [], ms }
    if (ms > group.ms) Object.assign(group, { duration: d.duration, ms })
    if (!group.scenarios.includes(d.scenario)) group.scenarios.push(d.scenario)
    groups.set(d.type, group)
  }
  return [...groups.values()].map(({ type, duration, scenarios }) => ({
    type,
    duration,
    scenarios,
  }))
}

export interface ScenarioSummary {
  scenario: string
  detections: number
  events: number
  first: string
  last: string
}

/** Detections per scenario, busiest first; alerts arrive oldest first. */
export function summarizeAlerts(alerts: ReportAlertDto[]): ScenarioSummary[] {
  const byScenario = new Map<string, ScenarioSummary>()
  for (const alert of alerts) {
    const at = alert.startAt ?? alert.createdAt
    const summary = byScenario.get(alert.scenario)
    if (summary) {
      summary.detections += 1
      summary.events += alert.eventsCount
      // Compared as parsed times, because LAPI times carry nanoseconds and
      // "10:00:00.5Z" sorts before "10:00:00Z" as a string.
      if (Date.parse(at) < Date.parse(summary.first)) summary.first = at
      if (Date.parse(at) > Date.parse(summary.last)) summary.last = at
    } else {
      byScenario.set(alert.scenario, {
        scenario: alert.scenario,
        detections: 1,
        events: alert.eventsCount,
        first: at,
        last: at,
      })
    }
  }
  return [...byScenario.values()].sort(
    (a, b) => b.detections - a.detections || a.scenario.localeCompare(b.scenario),
  )
}

/** "3h12m" from Go's "3h12m5.123s"; long bans keep only hours and minutes. */
function shortDuration(value: string): string {
  const ms = goDurationMs(value)
  if (ms === null) return value
  const minutes = Math.max(1, Math.round(ms / 60_000))
  const hours = Math.floor(minutes / 60)
  return hours ? `${hours}h${String(minutes % 60).padStart(2, "0")}m` : `${minutes}m`
}

/** The IP's CrowdSec scenarios, manual decisions left out. */
function detectedScenarios(ip: ReportIpDto): Set<string> {
  const names = new Set<string>()
  for (const a of ip.alerts) if (a.scenario !== MANUAL) names.add(a.scenario)
  for (const d of ip.decisions) if (d.scenario !== MANUAL) names.add(d.scenario)
  return names
}

/** Sentences describing the traffic, gated by the inspector's chip thresholds. */
export function behaviorFindings(ip: ReportIpDto, granularity: "hourly" | "daily"): string[] {
  const t = SIGNAL_THRESHOLDS
  const total = ip.totalRequests
  const out: string[] = []
  if (total >= t.errorShareMinRequests && ip.status4xx / total >= t.errorShareMin) {
    out.push(
      `${pct(ip.status4xx, total)} of the requests got a 4xx response, so they asked for paths that do not exist or that the server refuses.`,
    )
  }
  if (ip.distinctPaths >= t.distinctPathsMin) {
    out.push(
      `It requested ${count(ip.distinctPaths)} distinct paths, a pattern of automated scanning.`,
    )
  }
  if (ip.peak && total >= t.burstMinRequests && ip.peak.hits / total >= t.burstShare) {
    const span = granularity === "hourly" ? "hour" : "day"
    const start =
      granularity === "hourly"
        ? utc(ip.peak.timestamp, "minutes")
        : utc(ip.peak.timestamp).slice(0, 10)
    out.push(
      `${count(ip.peak.hits)} of the requests (${pct(ip.peak.hits, total)}) arrived in the ${span} starting ${start} UTC.`,
    )
  }
  if (ip.malformedRequests > 0) {
    out.push(
      `${plural(ip.malformedRequests, "request")} ${ip.malformedRequests === 1 ? "was" : "were"} not valid HTTP.`,
    )
  }
  return out
}

function scenarioLine(summary: ScenarioSummary): string {
  const name = summary.scenario === MANUAL ? "manual decision" : summary.scenario
  const when =
    summary.detections === 1
      ? `at ${utc(summary.first)}`
      : `${utc(summary.first, "minutes")} to ${utc(summary.last, "minutes")}`
  return `- ${name}: ${plural(summary.detections, "detection")}, ${plural(summary.events, "event")}, ${when}`
}

function networkLabel(ip: ReportIpDto): string | null {
  const parts = []
  if (ip.asn != null) parts.push(`AS${ip.asn}${ip.asnOrganization ? ` ${ip.asnOrganization}` : ""}`)
  if (ip.countryCode) parts.push(ip.countryCode)
  return parts.length ? parts.join(", ") : null
}

/** "Spamhaus DROP SBL000042 (198.51.100.0/24), ASN-DROP AS64500", naming only the listings that apply. */
function listedOn(ip: ReportIpDto): string | null {
  const listings = []
  if (ip.dropNetwork)
    listings.push(`Spamhaus DROP ${ip.dropNetwork.sblId} (${ip.dropNetwork.cidr})`)
  if (ip.asnDrop && ip.asn != null) listings.push(`ASN-DROP AS${ip.asn}`)
  return listings.length ? listings.join(", ") : null
}

/** A DROP network that holds some of a report's addresses. */
export interface AddressDropNetwork extends ReportDropNetworkDto {
  addresses: number
}

/** The DROP networks holding the report's addresses, the fullest first. */
export function addressDropNetworks(ips: ReportIpDto[]): AddressDropNetwork[] {
  const byCidr = new Map<string, AddressDropNetwork>()
  for (const ip of ips) {
    if (!ip.dropNetwork) continue
    const known = byCidr.get(ip.dropNetwork.cidr)
    if (known) known.addresses += 1
    else byCidr.set(ip.dropNetwork.cidr, { ...ip.dropNetwork, addresses: 1 })
  }
  return [...byCidr.values()].sort(
    (a, b) => b.addresses - a.addresses || a.cidr.localeCompare(b.cidr),
  )
}

export interface ReportDropListings {
  dropNetwork: ReportDropNetworkDto | null
  asnDropAsn: number | null
  /** An ASN report's DROP networks among its addresses. Empty for an IP report. */
  addressNetworks: AddressDropNetwork[]
  /** How many addresses an ASN report holds. */
  addressCount: number
}

/**
 * The DROP listings of the report's target. An ASN report has no single
 * network, so it names its ASN and the DROP networks its addresses sit in.
 */
export function reportDropListings(report: AbuseReportResponse): ReportDropListings {
  const { target } = report
  const asnDropAsn = target.asnDrop && target.asn != null ? target.asn : null
  if (target.kind === "asn") {
    return {
      dropNetwork: null,
      asnDropAsn,
      addressNetworks: addressDropNetworks(report.ips),
      addressCount: report.ips.length,
    }
  }
  return {
    dropNetwork: report.ips[0]?.dropNetwork ?? null,
    asnDropAsn,
    addressNetworks: [],
    addressCount: 0,
  }
}

/** Which DROP badge the dialog title carries: the network listing wins, since it names the SBL record. */
export function titleDropBadgeKind({
  dropNetwork,
  asnDropAsn,
}: Pick<ReportDropListings, "dropNetwork" | "asnDropAsn">): "network" | "asn" | null {
  if (dropNetwork) return "network"
  return asnDropAsn != null ? "asn" : null
}

/** Whether the report covers this target, whatever its time range, line count or address cap. */
export function reportIsFor(report: AbuseReportResponse, target: AbuseReportTarget): boolean {
  if (target.kind === "ip")
    return report.target.kind === "ip" && report.target.ipAddress === canonicalIp(target.ip)
  return report.target.kind === "asn" && report.target.asn === target.asn
}

/** The bold first sentence of the dialog's DROP notice, or null when nothing is listed. */
export function dropNoticeHeadline({
  dropNetwork,
  asnDropAsn,
  addressNetworks,
  addressCount,
}: ReportDropListings): string | null {
  const clauses = []
  if (dropNetwork) clauses.push(`On the DROP list as ${dropNetwork.sblId} (${dropNetwork.cidr})`)
  if (asnDropAsn != null) clauses.push(`AS${asnDropAsn} is on ASN-DROP`)
  if (addressNetworks.length) clauses.push(addressesInDropClause(addressNetworks, addressCount))
  if (!clauses.length) return null
  const headline = clauses.join(", and ")
  return `${headline[0].toUpperCase()}${headline.slice(1)}.`
}

/** "all 25 addresses the report lists are in DROP networks" or "3 of the 25 addresses the report lists are in a DROP network". */
function addressesInDropClause(
  addressNetworks: AddressDropNetwork[],
  addressCount: number,
): string {
  const inDrop = addressNetworks.reduce((sum, network) => sum + network.addresses, 0)
  const where = addressNetworks.length === 1 ? "in a DROP network" : "in DROP networks"
  if (inDrop === addressCount) {
    return addressCount === 1
      ? `the one address the report lists is ${where}`
      : `all ${count(addressCount)} addresses the report lists are ${where}`
  }
  return `${count(inDrop)} of the ${count(addressCount)} addresses the report lists ${inDrop === 1 ? "is" : "are"} ${where}`
}

/** How many of the addresses are on AbuseIPDB's blacklist, matched in canonical form. */
export function blacklistedAddressCount(
  ips: readonly Pick<ReportIpDto, "ipAddress">[],
  blacklist: ReadonlySet<string>,
): number {
  return ips.filter((reportIp) =>
    blacklist.has(canonicalIp(reportIp.ipAddress) ?? reportIp.ipAddress),
  ).length
}

/** The bold first sentence of the dialog's blacklist notice, or null when nothing is listed. */
export function blacklistNoticeHeadline(
  kind: "ip" | "asn",
  listed: number,
  total: number,
): string | null {
  if (listed === 0) return null
  if (kind === "ip") return "On AbuseIPDB's blacklist, with a 100% abuse confidence score."
  const where = "on AbuseIPDB's blacklist"
  if (listed === total) {
    return total === 1
      ? `The one address the report lists is ${where}.`
      : `All ${count(total)} addresses the report lists are ${where}.`
  }
  return `${count(listed)} of the ${count(total)} addresses the report lists ${listed === 1 ? "is" : "are"} ${where}.`
}

/** The SBL records behind the report's DROP listings, with their check.spamhaus.org links. */
function dropRecordLines(ips: ReportIpDto[]): string[] {
  const networks = addressDropNetworks(ips)
  if (!networks.length) return []
  return [
    networks.length === 1 ? "Spamhaus DROP record:" : "Spamhaus DROP records:",
    ...networks.map(
      (network) => `${network.sblId} (${network.cidr}): ${sblRecordUrl(network.sblId)}`,
    ),
    "",
  ]
}

function ipSection(ip: ReportIpDto, report: AbuseReportResponse): string[] {
  const out = [`== ${ip.ipAddress} ==`]
  const network = networkLabel(ip)
  if (network) out.push(`Network: ${network}`)
  const listings = listedOn(ip)
  if (listings) out.push(`Listed on: ${listings}`)
  if (ip.totalRequests === 0) {
    out.push("No requests from this address in the reporting period.")
  } else {
    out.push(
      `Activity: ${plural(ip.totalRequests, "request")} from ${utc(ip.firstSeen ?? "")} to ${utc(ip.lastSeen ?? "")} UTC`,
      `Responses: 2xx ${count(ip.status2xx)}, 3xx ${count(ip.status3xx)}, 4xx ${count(ip.status4xx)}, 5xx ${count(ip.status5xx)}`,
    )
    const findings = behaviorFindings(ip, report.granularity)
    if (findings.length) out.push("Behavior:", ...findings.flatMap(bullet))
  }

  if (ip.alerts.length) {
    const scope = ip.alertsTruncated ? `, newest ${ip.alerts.length} only` : ""
    out.push(`CrowdSec detections (UTC${scope}):`, ...summarizeAlerts(ip.alerts).map(scenarioLine))
  } else if (ip.alertsTruncated) {
    out.push("CrowdSec detections: too many to fetch for this period.")
  }
  const decisions = groupDecisions(ip.decisions)
  if (decisions.length) {
    out.push(
      "Active CrowdSec decisions:",
      ...decisions
        .map((d) => {
          const reasons = d.scenarios.filter((name) => name !== MANUAL)
          const manual = reasons.length < d.scenarios.length ? "manual" : null
          const why = [reasons.join(", "), manual].filter(Boolean).join(", ")
          return bullet(`${d.type} for ${shortDuration(d.duration)} more: ${why}`)
        })
        .flat(),
    )
  }

  if (ip.paths.length) {
    const width = Math.max(...ip.paths.map((p) => count(p.hits).length))
    out.push(
      "Most requested paths:",
      ...ip.paths.map((p) => `  ${count(p.hits).padStart(width)}  ${printable(p.url)}`),
    )
  }
  if (ip.userAgents.length) {
    const width = Math.max(...ip.userAgents.map((u) => count(u.hits).length))
    out.push(
      "User agents:",
      ...ip.userAgents.map((u) => `  ${count(u.hits).padStart(width)}  ${printable(u.userAgent)}`),
    )
  }
  if (ip.lines.length) {
    const of =
      ip.lines.length < ip.totalRequests
        ? `newest ${count(ip.lines.length)} of ${count(ip.totalRequests)}`
        : `all ${count(ip.lines.length)}`
    out.push(
      `Log excerpt (${of} lines, UTC, target host and referrer withheld):`,
      ...ip.lines.map((l) => logLine(ip.ipAddress, l)),
    )
  }
  return out
}

function targetLabel(report: AbuseReportResponse): string {
  const { target } = report
  if (target.kind === "asn")
    return `AS${target.asn}${target.asnOrganization ? ` (${target.asnOrganization})` : ""}`
  return target.ipAddress ?? ""
}

function summaryTable(ips: ReportIpDto[]): string[] {
  const rows = ips.map((ip) => {
    const scenarios = [...detectedScenarios(ip)]
    const crowdsec =
      scenarios.length > 2
        ? `${scenarios.slice(0, 2).join(", ")}, +${scenarios.length - 2}`
        : scenarios.join(", ")
    return [
      ip.ipAddress,
      count(ip.totalRequests),
      ip.totalRequests ? pct(ip.status4xx, ip.totalRequests) : "-",
      ip.firstSeen ? utc(ip.firstSeen, "minutes") : "-",
      ip.lastSeen ? utc(ip.lastSeen, "minutes") : "-",
      crowdsec || "-",
    ]
  })
  const header = [
    "IP address",
    "Requests",
    "4xx",
    "First seen (UTC)",
    "Last seen (UTC)",
    "CrowdSec",
  ]
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)))
  const numeric = new Set([1, 2])
  const render = (cells: string[]) =>
    cells
      .map((cell, i) =>
        i === cells.length - 1
          ? cell
          : numeric.has(i)
            ? cell.padStart(widths[i])
            : cell.padEnd(widths[i]),
      )
      .join("  ")
      .trimEnd()
  return [render(header), ...rows.map(render)]
}

/** The opening paragraph: who, how much, when, and what CrowdSec saw. */
function opening(report: AbuseReportResponse): string[] {
  const period = `between ${utc(report.startDate, "minutes")} and ${utc(report.endDate, "minutes")} UTC`
  const ips = report.ips
  const lines: string[] = []

  if (report.target.kind === "asn") {
    lines.push(
      `${plural(report.ipCount, "IP address", "IP addresses")} in ${targetLabel(report)} sent ${plural(report.totalRequests, "HTTP request")} to a web server I operate ${period}.`,
    )
  } else {
    const ip = ips[0]
    const network = ip ? networkLabel(ip) : null
    const sent = report.totalRequests
      ? plural(report.totalRequests, "HTTP request")
      : "no HTTP requests"
    lines.push(
      `The IP address ${targetLabel(report)}${network ? ` (${network})` : ""} sent ${sent} to a web server I operate ${period}.`,
    )
  }
  const total = report.totalRequests
  if (
    total >= SIGNAL_THRESHOLDS.errorShareMinRequests &&
    report.status4xx / total >= SIGNAL_THRESHOLDS.errorShareMin
  ) {
    lines.push(
      `${pct(report.status4xx, total)} of those requests got a 4xx response, which points to automated scanning rather than normal visits.`,
    )
  }

  const byScenario = new Map<string, number>()
  let flagged = 0
  for (const ip of ips) {
    const names = detectedScenarios(ip)
    if (names.size) flagged += 1
    for (const name of names) byScenario.set(name, (byScenario.get(name) ?? 0) + 1)
  }
  if (flagged) {
    const top = [...byScenario.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, SUMMARY_SCENARIOS)
    const names = top
      .map(([name, n]) => (report.target.kind === "asn" ? `${name} (${n})` : name))
      .join(", ")
    const who =
      report.target.kind !== "asn"
        ? "it"
        : flagged === ips.length
          ? ips.length === 1
            ? "the address listed below"
            : `all ${count(ips.length)} addresses listed below`
          : `${flagged} of the ${plural(ips.length, "address", "addresses")} listed below`
    const more = byScenario.size > top.length ? `, and ${byScenario.size - top.length} more` : ""
    lines.push(`CrowdSec flagged ${who} for ${names}${more}.`)
  }
  if (report.totalRequests || flagged) lines.push("Please investigate and stop this activity.")
  return wrap(lines.join(" "))
}

/** The report as plain text for an email body or an abuse form. */
export function formatAbuseReportText(
  report: AbuseReportResponse,
  contact?: AbuseContactResponse | null,
): string {
  const out: string[] = []
  const days = `${utc(report.startDate).slice(0, 10)} to ${utc(report.endDate).slice(0, 10)}`
  const scope = report.target.kind === "asn" ? `, ${plural(report.ipCount, "IP", "IPs")}` : ""
  out.push(`Subject: Abuse report for ${targetLabel(report)}${scope}, ${days}`)
  if (contact?.abuseEmails.length) out.push(`To: ${contact.abuseEmails.join(", ")}`)
  out.push("", "Hello,", "", ...opening(report), "")
  if (
    report.target.kind === "asn" &&
    !report.ips.length &&
    report.target.asnDrop &&
    report.target.asn != null
  ) {
    out.push(`Listed on: ASN-DROP AS${report.target.asn}`, "")
  }

  if (report.target.kind === "asn" && report.ips.length) {
    const partial = report.ipCount > report.ips.length
    out.push(
      partial
        ? `The ${plural(report.ips.length, "busiest address", "busiest addresses")} of the ${count(report.ipCount)}:`
        : "The addresses:",
      "",
      ...summaryTable(report.ips),
      "",
    )
  }
  out.push(...dropRecordLines(report.ips))
  if (contact && (contact.name || contact.cidrs.length)) {
    const holder = [
      contact.name,
      contact.handle && contact.handle !== contact.name ? contact.handle : null,
    ]
      .filter(Boolean)
      .join(" / ")
    const range = contact.cidrs.length
      ? contact.cidrs.join(", ")
      : [contact.startAddress, contact.endAddress].filter(Boolean).join(" - ")
    out.push(
      `Registry record (${contact.registry}): ${[holder, range].filter(Boolean).join(", ")}`,
      "",
    )
  }
  out.push(
    ...wrap("All times are UTC. The target host is withheld; I can confirm it on request."),
    "",
  )

  for (const ip of report.ips) out.push(...ipSection(ip, report), "")
  return `${out.join("\n").trimEnd()}\n`
}

/** Spreadsheets run cells that start with these as formulas. */
const FORMULA_START = /^[=+\-@\t\r]/

function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return ""
  let text = String(value)
  if (typeof value === "string" && FORMULA_START.test(text)) text = `'${text}`
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export const CSV_COLUMNS = [
  "timestamp_utc",
  "source_ip",
  "asn",
  "as_organization",
  "country",
  "method",
  "path",
  "http_version",
  "status",
  "bytes",
  "user_agent",
  "drop_network",
  "drop_sbl",
] as const

/** Every log line in the report, one row each, for providers that ask for CSV. */
export function formatAbuseReportCsv(report: AbuseReportResponse): string {
  const rows = [CSV_COLUMNS.join(",")]
  for (const ip of report.ips) {
    for (const line of ip.lines) {
      rows.push(
        [
          new Date(line.timestamp).toISOString(),
          ip.ipAddress,
          ip.asn,
          ip.asnOrganization,
          ip.countryCode,
          line.method,
          line.url,
          line.httpVersion,
          line.statusCode,
          line.bytesSent,
          line.userAgent,
          ip.dropNetwork?.cidr,
          ip.dropNetwork?.sblId,
        ]
          .map(csvCell)
          .join(","),
      )
    }
  }
  return `${rows.join("\r\n")}\r\n`
}

/** A file name such as "abuse-report-AS396982-2026-09-26.txt". */
export function reportFileName(report: AbuseReportResponse, extension: "txt" | "csv"): string {
  const target =
    report.target.kind === "asn"
      ? `AS${report.target.asn}`
      : (report.target.ipAddress ?? "ip").replace(/:/g, "-")
  return `abuse-report-${target}-${utc(report.endDate).slice(0, 10)}.${extension}`
}
