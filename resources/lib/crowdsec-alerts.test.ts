import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test"
import type { AlertView } from "@/generated/api/types.gen"
import {
  ALERT_KIND_OPTIONS,
  MIN_ALERT_DAY,
  WHOLE_DAY_ROW_CAP,
  alertDayLabel,
  alertWindowParams,
  wholeDayFooter,
  nextAlertPageParam,
  parseAlertDay,
  rangeFromDay,
  ALERT_MAX_PAGES,
  ALERT_PAGE_SIZE,
  CHALLENGE_EVENT_KEYS,
  HTTP_EVENT_KEYS,
  MAX_ALERT_SCENARIOS,
  activeAlertFilters,
  alertBadge,
  alertDescription,
  alertOutcome,
  alertsEmptyMessage,
  alertHistoryFooter,
  alertSummary,
  asLabel,
  challengeContext,
  contextLabel,
  decisionHasAlert,
  eventExtras,
  formatGoDuration,
  groupConsecutiveAlerts,
  isRunOpen,
  hasHttpEvents,
  isChallengeEvent,
  kindBadgeClass,
  kindLabel,
  onlyScenario,
  parseScoreReasons,
  pickScenarios,
  runScenarioLabel,
  scenarioFilterAllowed,
  scenarioOptionLabel,
  scenarioOptions,
  toggleRun,
  shortFingerprint,
  signalNote,
  formatTimeLeft,
  timeLeftText,
} from "./crowdsec-alerts"

const HTTP_META = {
  ASNNumber: "48090",
  http_path: "/wp-json/",
  http_status: "404",
  http_verb: "GET",
  http_user_agent: "curl/8",
  target_fqdn: "example.org",
  timestamp: "2026-09-20T05:43:18Z",
  source_ip: "45.148.10.59",
  traefik_router_name: "web@docker",
}

describe("hasHttpEvents", () => {
  it("is true when any event carries an http_path", () => {
    expect(
      hasHttpEvents([
        { timestamp: "", meta: { log_type: "ssh" } },
        { timestamp: "", meta: HTTP_META },
      ]),
    ).toBe(true)
  })

  it("is false for non-HTTP scenarios such as ssh-bf", () => {
    expect(hasHttpEvents([{ timestamp: "", meta: { log_type: "ssh_failed-auth" } }])).toBe(false)
  })
})

describe("eventExtras", () => {
  it("drops the keys the HTTP columns and the sheet header already show", () => {
    expect(eventExtras(HTTP_META, HTTP_EVENT_KEYS)).toEqual([
      ["ASNNumber", "48090"],
      ["traefik_router_name", "web@docker"],
    ])
  })

  it("keeps the HTTP keys when there are no HTTP columns to show them", () => {
    expect(eventExtras({ http_path: "/x", timestamp: "t" }, [])).toEqual([["http_path", "/x"]])
  })
})

describe("contextLabel", () => {
  it("names the keys the hub collections ship", () => {
    expect(contextLabel("target_uri")).toBe("Targeted paths")
    expect(contextLabel("cve")).toBe("CVE")
    expect(contextLabel("fingerprint_id")).toBe("Fingerprint")
    expect(contextLabel("score_reasons")).toBe("Score reasons")
  })

  it("falls back to the raw key for custom context", () => {
    expect(contextLabel("my_custom_key")).toBe("my_custom_key")
  })
})

describe("formatGoDuration", () => {
  it("rounds Go's nanosecond precision to something readable", () => {
    expect(formatGoDuration("9.693947574s")).toBe("9.7 s")
    expect(formatGoDuration("15.003118825s")).toBe("15 s")
    expect(formatGoDuration("350.5ms")).toBe("351 ms")
    expect(formatGoDuration("812.4µs")).toBe("under 1 ms")
    expect(formatGoDuration("1m2.5s")).toBe("1m 3s")
    expect(formatGoDuration("2h3m4s")).toBe("2h 3m")
    expect(formatGoDuration("0s")).toBe("0 s")
  })

  it("returns null for anything that is not a Go duration", () => {
    expect(formatGoDuration("soon")).toBeNull()
  })
})

describe("alertSummary", () => {
  it("rewrites CrowdSec's overflow message without the nanoseconds and the Go timestamp", () => {
    const message =
      "Ip 3.82.141.143 performed 'crowdsecurity/http-probing' (11 events over 9.693947574s) at 2026-09-19 23:43:21.350888026 +0000 UTC"
    expect(alertSummary(message)).toBe(
      "IP 3.82.141.143 triggered this scenario with 11 events over 9.7 s.",
    )
  })

  it("uses the singular for one event", () => {
    const message =
      "Ip 1.2.3.4 performed 'crowdsecurity/CVE-2017-9841' (1 events over 0s) at 2026-09-19 23:43:21 +0000 UTC"
    expect(alertSummary(message)).toBe("IP 1.2.3.4 triggered this scenario with 1 event.")
  })

  it("keeps other messages, such as a manual ban reason, and fixes the Ip casing", () => {
    expect(alertSummary("manual ban from GeoMetrikks")).toBe("manual ban from GeoMetrikks")
    expect(alertSummary("Ip 1.2.3.4 was banned by hand")).toBe("IP 1.2.3.4 was banned by hand")
  })
})

describe("decisionHasAlert", () => {
  it("is true for a local IP decision with an id", () => {
    expect(decisionHasAlert("Ip", { id: 7, origin: "crowdsec" })).toBe(true)
    expect(decisionHasAlert("Ip", { id: 7, origin: "cscli" })).toBe(true)
  })

  it("is false for blocklist decisions, which share one alert per pull", () => {
    expect(decisionHasAlert("Ip", { id: 7, origin: "CAPI" })).toBe(false)
    expect(decisionHasAlert("Ip", { id: 7, origin: "lists" })).toBe(false)
  })

  it("is false without an id or for a non-IP scope", () => {
    expect(decisionHasAlert("Ip", { id: null, origin: "crowdsec" })).toBe(false)
    expect(decisionHasAlert("Range", { id: 7, origin: "crowdsec" })).toBe(false)
  })
})

describe("asLabel", () => {
  it("joins the name and the number", () => {
    expect(asLabel("Telenor", "2119")).toBe("Telenor (AS2119)")
  })

  it("shows whichever one the LAPI has", () => {
    expect(asLabel(null, "2119")).toBe("AS2119")
    expect(asLabel("Telenor", null)).toBe("Telenor")
    expect(asLabel(null, null)).toBeNull()
  })
})

const CHALLENGE_META = {
  bot_signals: "cdp",
  challenge_event: "rejected",
  challenge_fail_reason: "request score 100",
  fingerprint_bot: "true",
  fsid: "FS1_000010000000000000000_00010h02ba_1920x1200c20m32b00011h366c95_nb6tEurope-Oslo_h3af4_0100h63b845",
  http_user_agent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/153.0.0.0",
  log_type: "appsec-challenge",
  method: "POST",
  os: "Windows",
  request_score: "100",
  request_score_reasons: "cdp=100",
  request_uuid: "b350f54c-2e79-4dc2-af3c-163134d71c47",
  service: "appsec",
  source_ip: "193.212.3.50",
  target_host: "gflix.app",
  target_uri: "/",
  timestamp: "2026-09-26T12:33:41+00:00",
}

describe("kindLabel", () => {
  it("names the kinds the engine stamps", () => {
    expect(kindLabel("bot-detection")).toBe("Bot rejected")
    expect(kindLabel("waf")).toBe("WAF")
    expect(kindLabel("capi")).toBe("Blocklist")
    expect(kindLabel("papi")).toBe("Console")
    expect(kindLabel("cscli")).toBe("cscli")
  })

  it("is null for the default kind and for LAPIs that predate the field, so no badge shows", () => {
    expect(kindLabel("crowdsec")).toBeNull()
    expect(kindLabel(null)).toBeNull()
  })

  it("passes an unknown kind through", () => {
    expect(kindLabel("future-kind")).toBe("future-kind")
  })
})

describe("alertBadge", () => {
  it("marks a bot-detection alert as a rejection", () => {
    expect(alertBadge("bot-detection", "crowdsecurity/rejected-browser-submission")?.label).toBe(
      "Bot rejected",
    )
  })

  it("marks a ban from any bot challenge scenario as a bot ban", () => {
    expect(
      alertBadge("crowdsec", "crowdsecurity/appsec-bot-challenge-too-many-requests")?.label,
    ).toBe("Bot ban")
    expect(alertBadge("crowdsec", "crowdsecurity/appsec-bot-challenge-something-new")?.label).toBe(
      "Bot ban",
    )
  })

  it("falls back to the kind badge", () => {
    expect(alertBadge("waf", "crowdsecurity/vpatch-CVE-2024-1")?.label).toBe("WAF")
  })

  it("shows nothing for a log-scenario alert", () => {
    expect(alertBadge("crowdsec", "crowdsecurity/http-probing")).toBeNull()
  })
})

describe("parseScoreReasons", () => {
  it("splits the per-signal breakdown into signals and points", () => {
    expect(parseScoreReasons("cdp=100,utc_timezone=15")).toEqual([
      { signal: "cdp", points: 100 },
      { signal: "utc_timezone", points: 15 },
    ])
  })

  it("keeps a signal without points and ignores empty entries", () => {
    expect(parseScoreReasons("odd,,gpu_mismatch=30")).toEqual([
      { signal: "odd", points: null },
      { signal: "gpu_mismatch", points: 30 },
    ])
    expect(parseScoreReasons("")).toEqual([])
  })
})

describe("signalNote", () => {
  it("explains that an open DevTools window scores like a bot", () => {
    expect(signalNote("cdp")).toMatch(/DevTools/)
  })

  it("names automation frameworks and headless signals", () => {
    expect(signalNote("playwright")).toMatch(/Playwright/)
    expect(signalNote("headless_screen_resolution")).toMatch(/headless/i)
  })

  it("is null for a signal it does not know", () => {
    expect(signalNote("something_new")).toBeNull()
  })
})

describe("alertSummary for bot-detection messages", () => {
  it("rewrites a rejection with its score", () => {
    const message =
      "WAF bot-detection: 193.212.3.50 rejected by crowdsecurity/rejected-browser-submission (request score 100)"
    expect(alertSummary(message)).toBe("Browser challenge rejected with a score of 100.")
  })

  it("rewrites a failed submission with its reason", () => {
    const message =
      "WAF bot-detection: 1.2.3.4 failed by crowdsecurity/rejected-browser-submission (invalid HMAC in challenge response)"
    expect(alertSummary(message)).toBe(
      "Browser challenge failed: invalid HMAC in challenge response.",
    )
  })

  it("copes with a message without a detail", () => {
    expect(
      alertSummary(
        "WAF bot-detection: 1.2.3.4 rejected by crowdsecurity/rejected-browser-submission",
      ),
    ).toBe("Browser challenge rejected.")
  })
})

describe("challenge events", () => {
  it("recognises the appsec-challenge log type", () => {
    expect(isChallengeEvent(CHALLENGE_META)).toBe(true)
    expect(isChallengeEvent(HTTP_META)).toBe(false)
  })

  it("leaves only the fields the challenge row does not show", () => {
    expect(eventExtras(CHALLENGE_META, CHALLENGE_EVENT_KEYS).map(([key]) => key)).toEqual([
      "bot_signals",
      "fingerprint_bot",
      "fsid",
      "os",
      "request_score",
      "request_score_reasons",
      "request_uuid",
      "service",
    ])
  })
})

describe("challengeContext", () => {
  const context = [
    { key: "bot_detected", values: ["true"] },
    { key: "challenge_event", values: ["rejected"] },
    { key: "fail_reason", values: ["request score 100"] },
    { key: "fingerprint_id", values: [CHALLENGE_META.fsid] },
    { key: "request_score", values: ["100"] },
    { key: "score_reasons", values: ["cdp=100"] },
    { key: "user_agent", values: [CHALLENGE_META.http_user_agent] },
    { key: "target_uri", values: ["/"] },
    { key: "operating_system", values: ["Windows"] },
    { key: "my_custom_key", values: ["x"] },
  ]

  it("lifts the challenge fields out and leaves the rest for the generic list", () => {
    const { challenge, rest } = challengeContext(context)
    expect(challenge).toEqual({
      event: "rejected",
      failReason: "request score 100",
      score: 100,
      reasons: [{ signal: "cdp", points: 100 }],
      fingerprintId: CHALLENGE_META.fsid,
      operatingSystem: "Windows",
      userAgent: CHALLENGE_META.http_user_agent,
      targetUri: "/",
    })
    expect(rest.map((entry) => entry.key)).toEqual(["my_custom_key"])
  })

  it("does not mistake a log scenario's user agents and paths for a challenge", () => {
    const httpContext = [
      { key: "target_uri", values: ["/.env"] },
      { key: "user_agent", values: ["Mozilla/5.0"] },
      { key: "status", values: ["403", "404"] },
    ]
    const { challenge, rest } = challengeContext(httpContext)
    expect(challenge).toBeNull()
    expect(rest).toEqual(httpContext)
  })

  it("has no challenge when the context carries none of the keys", () => {
    const { challenge, rest } = challengeContext([{ key: "cve", values: ["CVE-2017-9841"] }])
    expect(challenge).toBeNull()
    expect(rest).toHaveLength(1)
  })
})

describe("shortFingerprint", () => {
  it("keeps the head and the tail of a long id", () => {
    expect(shortFingerprint(CHALLENGE_META.fsid)).toBe("FS1_0000…h63b845")
  })

  it("leaves a short id alone", () => {
    expect(shortFingerprint("FS1_abc")).toBe("FS1_abc")
  })
})

describe("alertDescription", () => {
  it("uses the singular for one event", () => {
    expect(
      alertDescription({ id: 13087, createdAt: "2026-09-26T12:33:42Z", eventsCount: 1 }),
    ).toMatch(/· 1 event$/)
    expect(alertDescription({ id: 7, createdAt: "2026-09-26T12:33:42Z", eventsCount: 6 })).toMatch(
      /· 6 events$/,
    )
  })

  it("leaves out the number when the alert has no id", () => {
    const description = alertDescription({
      id: null,
      createdAt: "2026-09-26T12:33:42Z",
      eventsCount: 1,
    })
    expect(description).toBe(`${new Date("2026-09-26T12:33:42Z").toLocaleString()} · 1 event`)
    expect(description).not.toContain("#")
  })
})

describe("kindBadgeClass", () => {
  it("gives WAF and bot detection their own colors", () => {
    expect(kindBadgeClass("waf")).toMatch(/sky/)
    expect(kindBadgeClass("bot-detection")).toMatch(/violet/)
    expect(kindBadgeClass("waf")).not.toBe(kindBadgeClass("bot-detection"))
  })

  it("leaves the other kinds on the default badge", () => {
    expect(kindBadgeClass("capi")).toBe("")
    expect(kindBadgeClass("future-kind")).toBe("")
  })
})

describe("alertHistoryFooter", () => {
  const capRows = ALERT_MAX_PAGES * ALERT_PAGE_SIZE
  const pause = "Updates pause while older alerts are loaded."
  const base = { hasNextPage: true, isPlaceholderData: false, kind: "all" as const }

  it("offers Load older on the first page without pausing updates", () => {
    expect(alertHistoryFooter({ ...base, rowCount: 50, pageCount: 1 })).toEqual({
      text: "Showing 50 alerts",
      showLoadOlder: true,
      showBackToNewest: false,
    })
  })

  it("says updates pause and offers Back to newest once older pages are loaded", () => {
    expect(alertHistoryFooter({ ...base, rowCount: 100, pageCount: 2 })).toEqual({
      text: `Showing 100 alerts. ${pause}`,
      showLoadOlder: true,
      showBackToNewest: true,
    })
  })

  it("says so once the window has no older alerts", () => {
    expect(alertHistoryFooter({ ...base, rowCount: 1, pageCount: 1, hasNextPage: false })).toEqual({
      text: "Showing 1 alert. No older alerts in this window.",
      showLoadOlder: false,
      showBackToNewest: false,
    })
  })

  it("keeps the pause and Back to newest after paging to the end", () => {
    expect(
      alertHistoryFooter({ ...base, rowCount: 120, pageCount: 3, hasNextPage: false }),
    ).toEqual({
      text: `Showing 120 alerts. No older alerts in this window. ${pause}`,
      showLoadOlder: false,
      showBackToNewest: true,
    })
  })

  it("stops at the page cap and points at the filters", () => {
    expect(alertHistoryFooter({ ...base, rowCount: capRows, pageCount: ALERT_MAX_PAGES })).toEqual({
      text: `Showing ${capRows.toLocaleString()} alerts. Filter by IP or scenario to go further back. ${pause}`,
      showLoadOlder: false,
      showBackToNewest: true,
    })
    expect(capRows.toLocaleString("en-US")).toBe("1,000")
  })

  it("points only at the IP filter at the cap on the Bot tab", () => {
    expect(
      alertHistoryFooter({ ...base, kind: "bot", rowCount: capRows, pageCount: ALERT_MAX_PAGES })
        .text,
    ).toBe(`Showing ${capRows.toLocaleString()} alerts. Filter by IP to go further back. ${pause}`)
  })

  it("reports the end, not the cap, when the last page lands on the cap", () => {
    expect(
      alertHistoryFooter({
        ...base,
        rowCount: capRows,
        pageCount: ALERT_MAX_PAGES,
        hasNextPage: false,
      }).text,
    ).toBe(`Showing ${capRows.toLocaleString()} alerts. No older alerts in this window. ${pause}`)
  })

  it("claims neither an end, a cap nor a pause while placeholder rows stand in", () => {
    expect(
      alertHistoryFooter({
        ...base,
        rowCount: 100,
        pageCount: 2,
        hasNextPage: false,
        isPlaceholderData: true,
      }),
    ).toEqual({
      text: "Showing 100 alerts",
      showLoadOlder: false,
      showBackToNewest: false,
    })
  })
})

describe("alertsEmptyMessage", () => {
  it("names what each kind needs when its view is empty", () => {
    expect(alertsEmptyMessage("all")).toBe("No alerts in this window.")
    expect(alertsEmptyMessage("crowdsec")).toBe("No alerts of this kind in this window.")
    expect(alertsEmptyMessage("waf")).toBe(
      "No WAF alerts in this window. WAF alerts need AppSec enabled on a bouncer.",
    )
    expect(alertsEmptyMessage("bot")).toBe(
      "No bot challenge alerts in this window. The bot challenge needs CrowdSec 1.8 and a bouncer that supports it.",
    )
  })

  it("labels the kind options", () => {
    expect(ALERT_KIND_OPTIONS.map((option) => option.label)).toEqual([
      "All kinds",
      "Log scenarios",
      "WAF",
      "Bot detection",
    ])
  })
})

describe("alertOutcome", () => {
  it("says an alert without decisions only raised an alert", () => {
    expect(alertOutcome({ decisionTypes: [], decisionCount: 0, activeDecisionCount: 0 })).toEqual({
      text: "Alert only",
      muted: true,
    })
  })

  it("names a single decision's type and whether it still applies", () => {
    expect(
      alertOutcome({ decisionTypes: ["ban"], decisionCount: 1, activeDecisionCount: 1 }),
    ).toEqual({
      text: "Ban, active",
      muted: false,
    })
    expect(
      alertOutcome({ decisionTypes: ["ban"], decisionCount: 1, activeDecisionCount: 0 }),
    ).toEqual({
      text: "Ban, expired",
      muted: true,
    })
    expect(
      alertOutcome({ decisionTypes: ["captcha"], decisionCount: 1, activeDecisionCount: 1 }).text,
    ).toBe("Captcha, active")
  })

  it("counts decisions once there is more than one", () => {
    expect(
      alertOutcome({ decisionTypes: ["ban", "captcha"], decisionCount: 2, activeDecisionCount: 1 }),
    ).toEqual({ text: "2 decisions, 1 active", muted: false })
    expect(
      alertOutcome({ decisionTypes: ["ban"], decisionCount: 3, activeDecisionCount: 0 }),
    ).toEqual({
      text: "3 decisions, 0 active",
      muted: true,
    })
  })

  it("falls back to Alert only when a decision count comes without its type", () => {
    expect(alertOutcome({ decisionTypes: [], decisionCount: 1, activeDecisionCount: 1 })).toEqual({
      text: "Alert only",
      muted: true,
    })
  })
})

let nextAlertId = 1

function makeAlert(
  value: string,
  kind: string | null,
  scenario = "crowdsecurity/http-probing",
): AlertView {
  const id = nextAlertId++
  return {
    id,
    value,
    kind,
    scenario,
    scope: "Ip",
    createdAt: "2026-09-28T10:43:44Z",
    message: "",
    eventsCount: 1,
    machineId: "localhost",
    asName: null,
    countryCode: null,
    countryName: null,
    decisionCount: 0,
    decisionTypes: [],
    activeDecisionCount: 0,
  }
}

const runSizes = (alerts: AlertView[]) =>
  groupConsecutiveAlerts(alerts).map((alertRun) => alertRun.alerts.length)

describe("groupConsecutiveAlerts", () => {
  it("merges adjacent alerts with the same source and kind across scenarios", () => {
    const alerts = [
      makeAlert("136.113.203.55", "waf", "crowdsecurity/vpatch-CVE-2023-1"),
      makeAlert("136.113.203.55", "waf", "crowdsecurity/vpatch-CVE-2024-2"),
      makeAlert("136.113.203.55", "waf", "crowdsecurity/vpatch-CVE-2023-1"),
    ]
    const runs = groupConsecutiveAlerts(alerts)
    expect(runs).toHaveLength(1)
    expect(runs[0].alerts).toEqual(alerts)
    expect(runs[0].key).toBe(String(alerts[2].id))
  })

  it("keeps a run's key when a newer alert from the same source joins it", () => {
    const alerts = [makeAlert("1.1.1.1", "waf"), makeAlert("1.1.1.1", "waf")]
    const [before] = groupConsecutiveAlerts(alerts)
    const [after] = groupConsecutiveAlerts([makeAlert("1.1.1.1", "waf"), ...alerts])
    expect(after.alerts).toHaveLength(3)
    expect(after.key).toBe(before.key)
  })

  it("keys a run by time and source when its oldest alert has no id", () => {
    const alert = { ...makeAlert("1.1.1.1", "waf"), id: null }
    expect(groupConsecutiveAlerts([alert])[0].key).toBe(`${alert.createdAt}:1.1.1.1`)
  })

  it("keeps an interrupted run apart", () => {
    expect(
      runSizes([
        makeAlert("1.1.1.1", "waf"),
        makeAlert("2.2.2.2", "waf"),
        makeAlert("1.1.1.1", "waf"),
      ]),
    ).toEqual([1, 1, 1])
  })

  it("keeps different kinds apart", () => {
    expect(runSizes([makeAlert("1.1.1.1", "waf"), makeAlert("1.1.1.1", "crowdsec")])).toEqual([
      1, 1,
    ])
  })

  it("treats a missing kind as its own kind", () => {
    expect(runSizes([makeAlert("1.1.1.1", null), makeAlert("1.1.1.1", null)])).toEqual([2])
    expect(runSizes([makeAlert("1.1.1.1", null), makeAlert("1.1.1.1", "crowdsec")])).toEqual([1, 1])
  })

  it("merges runs across page boundaries", () => {
    const page1 = [makeAlert("2.2.2.2", "crowdsec"), makeAlert("1.1.1.1", "waf")]
    const page2 = [makeAlert("1.1.1.1", "waf"), makeAlert("3.3.3.3", "waf")]
    expect(runSizes(page1.concat(page2))).toEqual([1, 2, 1])
  })
})

describe("runScenarioLabel", () => {
  it("is null when every alert in the run has the same scenario", () => {
    const alerts = [makeAlert("1.1.1.1", "waf"), makeAlert("1.1.1.1", "waf")]
    expect(runScenarioLabel({ key: "1", alerts })).toBeNull()
  })

  it("counts the distinct scenarios of a mixed run", () => {
    const scenarios = ["a", "b", "c", "d"]
    const alerts = Array.from({ length: 12 }, (_, index) =>
      makeAlert("1.1.1.1", "waf", `crowdsecurity/vpatch-${scenarios[index % 4]}`),
    )
    expect(runScenarioLabel({ key: "1", alerts })).toBe("4 scenarios")
  })
})

describe("isRunOpen", () => {
  it("is closed until toggled, then open", () => {
    const [alertRun] = groupConsecutiveAlerts([
      makeAlert("1.1.1.1", "waf"),
      makeAlert("1.1.1.1", "waf"),
    ])
    expect(isRunOpen(alertRun, new Set())).toBe(false)
    expect(isRunOpen(alertRun, toggleRun(new Set(), alertRun))).toBe(true)
  })

  it("stays open when a newer alert joins the top of the run", () => {
    const alerts = [makeAlert("1.1.1.1", "waf"), makeAlert("1.1.1.1", "waf")]
    const expanded = toggleRun(new Set(), groupConsecutiveAlerts(alerts)[0])
    const [refreshed] = groupConsecutiveAlerts([makeAlert("1.1.1.1", "waf"), ...alerts])
    expect(isRunOpen(refreshed, expanded)).toBe(true)
  })

  it("stays open when its oldest alert drops off the bottom", () => {
    const alerts = [
      makeAlert("1.1.1.1", "waf"),
      makeAlert("1.1.1.1", "waf"),
      makeAlert("1.1.1.1", "waf"),
    ]
    const expanded = toggleRun(new Set(), groupConsecutiveAlerts(alerts)[0])
    const [refreshed] = groupConsecutiveAlerts(alerts.slice(0, 2))
    expect(isRunOpen(refreshed, expanded)).toBe(true)
  })

  it("closes when toggled again, including alerts that joined while open", () => {
    const alerts = [makeAlert("1.1.1.1", "waf"), makeAlert("1.1.1.1", "waf")]
    const expanded = toggleRun(new Set(), groupConsecutiveAlerts(alerts)[0])
    const [refreshed] = groupConsecutiveAlerts([makeAlert("1.1.1.1", "waf"), ...alerts])
    const collapsed = toggleRun(expanded, refreshed)
    expect(isRunOpen(refreshed, collapsed)).toBe(false)
    expect(collapsed.size).toBe(0)
  })

  it("leaves other runs as they were", () => {
    const [first, second] = groupConsecutiveAlerts([
      makeAlert("1.1.1.1", "waf"),
      makeAlert("2.2.2.2", "waf"),
    ])
    const expanded = toggleRun(new Set(), first)
    expect(isRunOpen(second, expanded)).toBe(false)
  })
})

describe("scenarioFilterAllowed", () => {
  it("rules out a scenario filter for the bot group only", () => {
    expect(scenarioFilterAllowed("bot")).toBe(false)
    expect(scenarioFilterAllowed("all")).toBe(true)
    expect(scenarioFilterAllowed("waf")).toBe(true)
    expect(scenarioFilterAllowed("crowdsec")).toBe(true)
  })
})

describe("scenarioOptions", () => {
  const counts = [
    { scenario: "crowdsecurity/http-probing", count: 41 },
    { scenario: "crowdsecurity/ssh-bf", count: 3 },
  ]

  it("lists the counted scenarios in their order", () => {
    expect(scenarioOptions(counts, [])).toEqual([
      "crowdsecurity/http-probing",
      "crowdsecurity/ssh-bf",
    ])
  })

  it("keeps picked scenarios the count missed", () => {
    expect(scenarioOptions(counts, ["crowdsecurity/ssh-bf", "crowdsecurity/http-crawl"])).toEqual([
      "crowdsecurity/http-probing",
      "crowdsecurity/ssh-bf",
      "crowdsecurity/http-crawl",
    ])
  })

  it("offers the picked scenarios before the counts arrive", () => {
    expect(scenarioOptions(undefined, ["crowdsecurity/ssh-bf"])).toEqual(["crowdsecurity/ssh-bf"])
  })
})

describe("scenarioOptionLabel", () => {
  it("shows the last path segment and the count", () => {
    expect(scenarioOptionLabel("crowdsecurity/http-probing", 41)).toBe("http-probing · 41")
  })

  it("shows the name alone when the count is unknown", () => {
    expect(scenarioOptionLabel("crowdsecurity/http-probing", undefined)).toBe("http-probing")
  })

  it("keeps a name without a path", () => {
    expect(scenarioOptionLabel("manual ban", 2)).toBe("manual ban · 2")
  })
})

describe("pickScenarios", () => {
  const five = Array.from(
    { length: MAX_ALERT_SCENARIOS },
    (_, index) => `crowdsecurity/scenario-${index}`,
  )

  it("takes picks up to the cap", () => {
    expect(pickScenarios(five.slice(0, 4), five)).toEqual(five)
  })

  it("ignores a pick past the cap", () => {
    expect(pickScenarios(five, [...five, "crowdsecurity/one-too-many"])).toBe(five)
  })

  it("always takes a removal", () => {
    expect(pickScenarios(five, five.slice(1))).toEqual(five.slice(1))
  })
})

describe("onlyScenario", () => {
  it("filters to the one scenario and keeps a kind that allows it", () => {
    expect(onlyScenario("waf", "crowdsecurity/vpatch-env-access")).toEqual({
      kind: "waf",
      scenarios: ["crowdsecurity/vpatch-env-access"],
    })
  })

  it("leaves the bot group for all kinds", () => {
    expect(onlyScenario("bot", "crowdsecurity/appsec-bot-challenge-too-many-requests")).toEqual({
      kind: "all",
      scenarios: ["crowdsecurity/appsec-bot-challenge-too-many-requests"],
    })
  })
})

describe("activeAlertFilters", () => {
  it("lists nothing while no filter is set", () => {
    expect(activeAlertFilters({ kind: "all", scenarios: [], ip: undefined })).toEqual([])
  })

  it("labels the kind with its tab label", () => {
    expect(activeAlertFilters({ kind: "waf", scenarios: [], ip: undefined })).toEqual([
      { group: "kind", label: "WAF" },
    ])
    expect(activeAlertFilters({ kind: "bot", scenarios: [], ip: undefined })).toEqual([
      { group: "kind", label: "Bot detection" },
    ])
  })

  it("names a single scenario by its short name and counts several", () => {
    expect(
      activeAlertFilters({ kind: "all", scenarios: ["crowdsecurity/http-probing"], ip: undefined }),
    ).toEqual([{ group: "scenario", label: "Scenario: http-probing" }])
    expect(
      activeAlertFilters({
        kind: "all",
        scenarios: ["crowdsecurity/http-probing", "crowdsecurity/ssh-bf"],
        ip: undefined,
      }),
    ).toEqual([{ group: "scenario", label: "2 scenarios" }])
  })

  it("keeps the kind, scenario, IP order and one entry per group", () => {
    expect(
      activeAlertFilters({
        kind: "crowdsec",
        scenarios: ["crowdsecurity/ssh-bf"],
        ip: "203.0.113.7",
      }),
    ).toEqual([
      { group: "kind", label: "Log scenarios" },
      { group: "scenario", label: "Scenario: ssh-bf" },
      { group: "ip", label: "203.0.113.7" },
    ])
  })

  it("treats an empty IP as no IP filter", () => {
    expect(activeAlertFilters({ kind: "all", scenarios: [], ip: "" })).toEqual([])
  })
})

describe("ALERT_KIND_OPTIONS descriptions", () => {
  it("explains every kind but All kinds", () => {
    expect(ALERT_KIND_OPTIONS.map((option) => option.description)).toEqual([
      null,
      "A scenario overflowed on your logs. Most bans come from here.",
      "An AppSec rule matched a request. Many never ban.",
      "Bot challenge rejections and the bans they lead to.",
    ])
  })
})

describe("formatTimeLeft", () => {
  it("shortens CrowdSec's Go durations", () => {
    expect(formatTimeLeft("3h49m12.5s")).toBe("3h 49m")
    expect(formatTimeLeft("165h2m1s")).toBe("6d 21h")
    expect(formatTimeLeft("47m3s")).toBe("47m")
    expect(formatTimeLeft("24h0m0s")).toBe("1d")
    expect(formatTimeLeft("31s")).toBe("under 1m")
    expect(formatTimeLeft("4h0m0s")).toBe("4h")
  })
  it("calls a decision years away Forever", () => {
    expect(formatTimeLeft("86471h2m44s")).toBe("Forever")
  })
  it("passes anything else through", () => {
    expect(formatTimeLeft("soon")).toBe("soon")
  })
})

describe("timeLeftText", () => {
  it("adds left to a duration but not to Forever", () => {
    expect(timeLeftText("3h49m0s")).toBe("3h 49m left")
    expect(timeLeftText("86471h2m44s")).toBe("Forever")
  })
})

describe("alert day windows", () => {
  let savedTz: string | undefined
  beforeEach(() => {
    savedTz = process.env.TZ
    process.env.TZ = "Europe/Oslo"
  })
  afterEach(() => {
    if (savedTz === undefined) delete process.env.TZ
    else process.env.TZ = savedTz
  })

  it("spans the 23 hours of a day the clocks go forward", () => {
    const window = alertWindowParams({ kind: "day", date: "2026-03-29" }, "2026-11-29")
    expect(window).toEqual({
      fromTimestamp: "2026-03-28T23:00:00.000Z",
      toTimestamp: "2026-03-29T22:00:00.000Z",
    })
  })

  it("starts Today at local midnight with no end", () => {
    expect(alertWindowParams({ kind: "today" }, "2026-11-29")).toEqual({
      fromTimestamp: "2026-11-28T23:00:00.000Z",
    })
  })

  it("passes a since range through", () => {
    expect(alertWindowParams({ kind: "since", since: "168h" }, "2026-11-29")).toEqual({
      since: "168h",
    })
  })
})

describe("parseAlertDay", () => {
  it("takes a real date from 2000 up to today", () => {
    expect(parseAlertDay("2026-11-29", "2026-11-29")).toBe("2026-11-29")
    expect(parseAlertDay(MIN_ALERT_DAY, "2026-11-29")).toBe("2000-01-01")
  })

  it("rejects anything else", () => {
    for (const value of ["2026-02-30", "nonsense", "2026-11-30", "1999-12-31", 20261127, undefined])
      expect(parseAlertDay(value, "2026-11-29")).toBeNull()
  })
})

describe("rangeFromDay", () => {
  const fallback = { kind: "since", since: "168h" } as const
  it("turns today's date into Today", () => {
    expect(rangeFromDay("2026-11-29", "2026-11-29", fallback)).toEqual({ kind: "today" })
  })
  it("turns another date into that day, and no date into the fallback", () => {
    expect(rangeFromDay("2026-11-27", "2026-11-29", fallback)).toEqual({
      kind: "day",
      date: "2026-11-27",
    })
    expect(rangeFromDay(null, "2026-11-29", fallback)).toBe(fallback)
  })
})

describe("alertDayLabel", () => {
  it("names the weekday, day and month the way the browser does", () => {
    const expected = new Intl.DateTimeFormat(undefined, {
      weekday: "short",
      day: "numeric",
      month: "short",
    }).format(new Date(2026, 10, 27, 12))
    expect(alertDayLabel("2026-11-27")).toBe(expected)
  })
})

describe("nextAlertPageParam", () => {
  const page = (rows: number, nextCursor: string | null) => ({
    alerts: Array.from({ length: rows }, () => ({}) as AlertView),
    nextCursor,
  })

  it("pages on with the cursor outside whole-day mode", () => {
    expect(nextAlertPageParam([page(50, "c1")], false, 50)).toEqual({ before: "c1", limit: 50 })
  })

  it("asks for only what is left of the whole-day cap", () => {
    const pages = [page(200, "a"), page(200, "b"), page(150, "c"), page(200, "d"), page(200, "e")]
    expect(nextAlertPageParam(pages, true, 200)).toEqual({ before: "e", limit: 50 })
  })

  it("stops at the cap or without a cursor", () => {
    const full = Array.from({ length: 5 }, (_, index) => page(200, `c${index}`))
    expect(full.reduce((sum, p) => sum + p.alerts.length, 0)).toBe(WHOLE_DAY_ROW_CAP)
    expect(nextAlertPageParam(full, true, 200)).toBeUndefined()
    expect(nextAlertPageParam([page(30, null)], true, 200)).toBeUndefined()
  })
})

describe("wholeDayFooter", () => {
  const base = { kind: "all" as const, isError: false, loading: false, cutOff: "no" as const }

  it("counts up while the day loads", () => {
    expect(
      wholeDayFooter({
        ...base,
        mode: "day",
        rowCount: 450,
        pageCount: 3,
        loading: true,
        cutOff: null,
      }).text,
    ).toBe("Loading the whole day… 450 alerts so far")
    expect(
      wholeDayFooter({
        ...base,
        mode: "today",
        rowCount: 450,
        pageCount: 3,
        loading: true,
        cutOff: null,
      }).text,
    ).toBe("Loading today… 450 alerts so far")
  })

  it("gives the total once the day is done", () => {
    expect(wholeDayFooter({ ...base, mode: "day", rowCount: 143, pageCount: 1 })).toEqual({
      text: "Showing 143 alerts.",
      showRefresh: false,
    })
    expect(wholeDayFooter({ ...base, mode: "day", rowCount: 1, pageCount: 1 }).text).toBe(
      "Showing 1 alert.",
    )
  })

  it("says a day was cut at the limit, and what to filter by", () => {
    expect(
      wholeDayFooter({ ...base, mode: "day", rowCount: 1000, pageCount: 5, cutOff: "yes" }).text,
    ).toBe("Showing the newest 1,000 alerts of the day. Filter by scenario or IP to see the rest.")
    expect(
      wholeDayFooter({
        ...base,
        kind: "bot",
        mode: "day",
        rowCount: 1000,
        pageCount: 5,
        cutOff: "yes",
      }).text,
    ).toBe("Showing the newest 1,000 alerts of the day. Filter by IP to see the rest.")
  })

  it("says more may be missing when it can't tell", () => {
    expect(
      wholeDayFooter({ ...base, mode: "day", rowCount: 400, pageCount: 10, cutOff: "maybe" }).text,
    ).toBe("Showing 400 alerts. More of this day may be missing; filter by scenario or IP.")
  })

  it("offers Refresh once Today holds more than one page", () => {
    expect(wholeDayFooter({ ...base, mode: "today", rowCount: 600, pageCount: 3 })).toEqual({
      text: "Showing 600 alerts. Updates pause while older alerts are loaded.",
      showRefresh: true,
    })
    expect(wholeDayFooter({ ...base, mode: "today", rowCount: 60, pageCount: 1 }).showRefresh).toBe(
      false,
    )
  })

  it("keeps Refresh on Today whatever the cut-off says", () => {
    for (const cutOff of ["yes", "maybe"] as const) {
      const footer = wholeDayFooter({
        ...base,
        mode: "today",
        rowCount: 1000,
        pageCount: 5,
        cutOff,
      })
      expect(footer.showRefresh).toBe(true)
      expect(footer.text).toMatch(/ Updates pause while older alerts are loaded\.$/)
    }
  })

  it("never says loading after an error", () => {
    expect(
      wholeDayFooter({
        ...base,
        mode: "today",
        rowCount: 200,
        pageCount: 1,
        isError: true,
        loading: true,
        cutOff: null,
      }).text,
    ).toBe("Showing 200 alerts.")
  })
})
