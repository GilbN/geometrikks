import { describe, expect, it } from "vite-plus/test"
import {
  activeTab,
  barItems,
  errorLogsNavState,
  errorLogsVisible,
  moreBadge,
  moreItems,
  slotFour,
} from "./phone-nav"

const ids = (items: { id: string }[]) => items.map((item) => item.id)

describe("slotFour", () => {
  it("is null while the status is loading", () => {
    expect(slotFour(undefined, false)).toBeNull()
  })
  it("is security when CrowdSec is enabled", () => {
    expect(slotFour({ enabled: true }, false)).toBe("security")
  })
  it("is analytics when CrowdSec is disabled", () => {
    expect(slotFour({ enabled: false }, false)).toBe("analytics")
  })
  it("is analytics when the status request failed", () => {
    expect(slotFour(undefined, true)).toBe("analytics")
  })
})

describe("barItems", () => {
  it("ends with the slot item", () => {
    expect(ids(barItems("security"))).toEqual(["overview", "map", "access-logs", "security"])
    expect(ids(barItems("analytics"))).toEqual(["overview", "map", "access-logs", "analytics"])
  })
  it("has three items while the slot is unknown", () => {
    expect(ids(barItems(null))).toEqual(["overview", "map", "access-logs"])
  })
})

describe("moreItems", () => {
  it("lists Analytics first when the slot is Security", () => {
    expect(ids(moreItems("security", false))).toEqual([
      "analytics",
      "geo-logs",
      "debug-logs",
      "settings",
    ])
  })
  it("omits Analytics when it is the slot", () => {
    expect(ids(moreItems("analytics", false))).toEqual(["geo-logs", "debug-logs", "settings"])
  })
  it("lists Analytics while the slot is unknown", () => {
    expect(ids(moreItems(null, false))).toEqual(["analytics", "geo-logs", "debug-logs", "settings"])
  })
  it("lists Error Logs first while it is visible", () => {
    expect(moreItems(null, true)[0].id).toBe("error-logs")
    expect(ids(moreItems("security", true))).toEqual([
      "error-logs",
      "analytics",
      "geo-logs",
      "debug-logs",
      "settings",
    ])
  })
  it("leaves Error Logs out while it is hidden", () => {
    expect(ids(moreItems(null, false))).not.toContain("error-logs")
  })
})

describe("errorLogsVisible", () => {
  it("navVisibleWithLinesOnly: shows the entry for lines from agents with no local paths", () => {
    expect(errorLogsVisible({ enabled: false, hasLines: true })).toBe(true)
  })
  it("shows the entry once error log paths are set", () => {
    expect(errorLogsVisible({ enabled: true, hasLines: false })).toBe(true)
  })
  it("hides the entry with no paths and no lines, or no status yet", () => {
    expect(errorLogsVisible({ enabled: false, hasLines: false })).toBe(false)
    expect(errorLogsVisible(undefined)).toBe(false)
  })
})

describe("errorLogsNavState", () => {
  const status = { enabled: true, hasLines: true, newCount: 3 }
  it("counts new problems from a fresh answer", () => {
    expect(errorLogsNavState(status, false)).toEqual({ visible: true, newCount: 3 })
  })
  it("keeps the entry but drops the count while the poll fails", () => {
    expect(errorLogsNavState(status, true)).toEqual({ visible: true, newCount: null })
  })
  it("has no entry and no count before the first answer", () => {
    expect(errorLogsNavState(undefined, false)).toEqual({ visible: false, newCount: null })
    expect(errorLogsNavState(undefined, true)).toEqual({ visible: false, newCount: null })
  })
})

describe("activeTab", () => {
  it("maps the root to overview and not every path", () => {
    expect(activeTab("/", "security")).toBe("overview")
    expect(activeTab("/geo-logs", "security")).toBe("more")
  })
  it("prefix matches the bar tabs on a segment boundary", () => {
    expect(activeTab("/map", null)).toBe("map")
    expect(activeTab("/access-logs/123", null)).toBe("access-logs")
    expect(activeTab("/mapx", null)).toBe("more")
  })
  it("sends Error Logs to more", () => {
    expect(activeTab("/error-logs", null)).toBe("more")
  })
  it("sends nested settings routes to more", () => {
    expect(activeTab("/settings/about", "security")).toBe("more")
  })
  it("follows the slot", () => {
    expect(activeTab("/security/alerts", "security")).toBe("security")
    expect(activeTab("/security/alerts", "analytics")).toBe("more")
    expect(activeTab("/analytics", "analytics")).toBe("analytics")
    expect(activeTab("/analytics", "security")).toBe("more")
  })
})

describe("moreBadge", () => {
  const quiet = {
    variant: "running" as const,
    changelogUnseen: false,
    releaseUnseen: false,
    reloadPending: false,
  }
  it("prefers amber over accent", () => {
    expect(moreBadge({ ...quiet, variant: "degraded", changelogUnseen: true })).toBe("amber")
    expect(moreBadge({ ...quiet, variant: "offline" })).toBe("amber")
    expect(moreBadge({ ...quiet, variant: "attention" })).toBe("amber")
  })
  it("uses accent for any unseen flag", () => {
    expect(moreBadge({ ...quiet, reloadPending: true })).toBe("accent")
    expect(moreBadge({ ...quiet, changelogUnseen: true })).toBe("accent")
    expect(moreBadge({ ...quiet, releaseUnseen: true })).toBe("accent")
  })
  it.each(["running", "disabled", "inactive"] as const)(
    "is null for %s when nothing needs attention",
    (variant) => {
      expect(moreBadge({ ...quiet, variant })).toBeNull()
    },
  )
})
