import type { TimelineMarker, TimelineSeriesConfig } from "@/components/log-timeline"
import type { ChartConfig } from "@/components/ui/chart"
import type { ErrorLogTimeline, ErrorTimelineMarker } from "@/lib/api"
import { strokes, type Mark } from "@/lib/color-vision"

const LEVEL_KEYS = ["emerg", "alert", "crit", "error", "warn", "notice", "info", "debug"] as const
type LevelKey = (typeof LEVEL_KEYS)[number]

const levelChartConfig = {
  emerg: {
    label: "emerg",
    color: "color-mix(in oklab, var(--data-error) 55%, var(--severity-end))",
  },
  alert: {
    label: "alert",
    color: "color-mix(in oklab, var(--data-error) 70%, var(--severity-end))",
  },
  crit: { label: "crit", color: "color-mix(in oklab, var(--data-error) 85%, var(--severity-end))" },
  error: { label: "error", color: "var(--data-error)" },
  warn: { label: "warn", color: "var(--data-warning)" },
  notice: {
    label: "notice",
    color: "color-mix(in oklab, var(--status-neutral) 55%, var(--severity-end))",
  },
  info: { label: "info", color: "var(--status-neutral)" },
  debug: { label: "debug", color: "color-mix(in oklab, var(--status-neutral) 74%, var(--card))" },
} satisfies ChartConfig

function levelMarks(patterned: boolean): Record<LevelKey, Mark> {
  return {
    emerg: { pattern: patterned ? "cross" : "solid", dash: patterned ? [9, 3] : undefined },
    alert: {
      pattern: patterned ? "horizontal" : "solid",
      dash: patterned ? [8, 2, 2, 2] : undefined,
    },
    crit: { pattern: patterned ? "rising" : "solid", dash: patterned ? strokes.dashed : undefined },
    error: {
      pattern: patterned ? "vertical" : "solid",
      dash: patterned ? strokes.dashDot : undefined,
    },
    warn: { pattern: patterned ? "dots" : "solid", dash: patterned ? strokes.dotted : undefined },
    notice: { pattern: patterned ? "falling" : "solid", dash: patterned ? [3, 2] : undefined },
    info: { pattern: "solid" },
    debug: {
      pattern: patterned ? "hollow" : "solid",
      dash: patterned ? [6, 2, 1, 2, 1, 2] : undefined,
    },
  }
}

export const ERROR_TIMELINE_CONFIG: TimelineSeriesConfig<ErrorLogTimeline, LevelKey> = {
  page: "error-logs",
  seriesLabel: "level",
  unit: { one: "line", other: "lines" },
  keys: LEVEL_KEYS,
  emptyKeys: ["error", "warn"],
  chartConfig: levelChartConfig,
  marks: levelMarks(false),
  shortLabels: {
    emerg: "emerg",
    alert: "alert",
    crit: "crit",
    error: "error",
    warn: "warn",
    notice: "notice",
    info: "info",
    debug: "debug",
  },
  toRows: (data) => data.buckets.map((bucket) => ({ ...bucket })),
}

/** The Problems tab's timeline: the Lines one, with a marker where each new problem began. */
export const ERROR_PROBLEMS_TIMELINE_CONFIG: TimelineSeriesConfig<ErrorLogTimeline, LevelKey> = {
  ...ERROR_TIMELINE_CONFIG,
  toMarkers: (data) => problemMarkers(data.markers),
  markerNoun: "new problems",
}

const patternedMarks = levelMarks(true)
export const errorTimelines = {
  solid: ERROR_TIMELINE_CONFIG,
  patterned: { ...ERROR_TIMELINE_CONFIG, marks: patternedMarks },
}
export const problemTimelines = {
  solid: ERROR_PROBLEMS_TIMELINE_CONFIG,
  patterned: { ...ERROR_PROBLEMS_TIMELINE_CONFIG, marks: patternedMarks },
}

/** A level's color on the page's charts, from the timeline config; muted for an unknown level. */
export function levelColor(level: string): string {
  return (LEVEL_KEYS as readonly string[]).includes(level)
    ? levelChartConfig[level as LevelKey].color
    : "var(--muted-foreground)"
}

/** The timeline's new-problem markers, each named after its signature. */
export function problemMarkers(markers: ErrorTimelineMarker[] | undefined): TimelineMarker[] {
  return (markers ?? []).map((marker) => ({
    id: marker.problemKey,
    timestamp: marker.timestamp,
    label: `New: ${marker.signature}`,
  }))
}
