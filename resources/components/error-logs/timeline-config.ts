import type { TimelineSeriesConfig } from "@/components/access-logs/log-timeline"
import type { ChartConfig } from "@/components/ui/chart"
import type { ErrorLogTimeline } from "@/lib/api"

const LEVEL_KEYS = ["emerg", "alert", "crit", "error", "warn", "notice", "info", "debug"] as const
type LevelKey = (typeof LEVEL_KEYS)[number]

const levelChartConfig = {
  emerg: {
    label: "emerg",
    color: "color-mix(in oklab, var(--destructive) 55%, var(--foreground))",
  },
  alert: {
    label: "alert",
    color: "color-mix(in oklab, var(--destructive) 70%, var(--foreground))",
  },
  crit: { label: "crit", color: "color-mix(in oklab, var(--destructive) 85%, var(--foreground))" },
  error: { label: "error", color: "var(--destructive)" },
  warn: { label: "warn", color: "var(--chart-3)" },
  notice: {
    label: "notice",
    color: "color-mix(in oklab, var(--chart-3) 45%, var(--muted-foreground))",
  },
  info: { label: "info", color: "var(--muted-foreground)" },
  debug: { label: "debug", color: "color-mix(in oklab, var(--muted-foreground) 55%, transparent)" },
} satisfies ChartConfig

export const ERROR_TIMELINE_CONFIG: TimelineSeriesConfig<ErrorLogTimeline, LevelKey> = {
  page: "error-logs",
  seriesLabel: "level",
  unit: { one: "line", other: "lines" },
  keys: LEVEL_KEYS,
  emptyKeys: ["error", "warn"],
  chartConfig: levelChartConfig,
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
  markerNoun: "new problems",
}
