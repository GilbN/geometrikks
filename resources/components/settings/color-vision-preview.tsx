import { useId, type CSSProperties } from "react"
import { ServerPin } from "@/components/map/server-pin"
import {
  HTTP_CLASSES,
  statusColor,
  httpMarks,
  visionPalette,
  type HttpClass,
} from "@/lib/color-vision"
import { DecisionRing } from "@/components/map/map-key"
import { MarkKey, Pattern } from "@/components/status-marks"
import type { ColorTheme, ColorVision, PatternStyle, ResolvedTheme } from "@/lib/theme"

const buckets = [
  [31, 8, 4, 2],
  [41, 9, 8, 3],
  [35, 8, 7, 4],
  [49, 11, 5, 3],
  [45, 9, 5, 2],
  [32, 5, 5, 3],
  [37, 7, 6, 3],
  [54, 11, 8, 7],
  [52, 13, 9, 12],
  [43, 11, 10, 7],
  [34, 9, 6, 4],
  [41, 8, 4, 4],
  [47, 12, 6, 4],
  [59, 10, 8, 5],
  [51, 9, 6, 4],
]
const routes: [HttpClass, number, number, number, number][] = [
  ["2xx", 53, 80, 97, 70],
  ["2xx", 270, 95, 203, 63],
  ["2xx", 121, 127, 125, 110],
  ["3xx", 202, 57, 162, 58],
  ["4xx", 233, 131, 185, 126],
  ["5xx", 75, 55, 118, 51],
]

function SampleMap() {
  return (
    <svg viewBox="29 43 264 100" className="size-full overflow-visible">
      <g fill="var(--muted)" stroke="var(--muted-foreground)" strokeOpacity=".36" strokeWidth=".8">
        <path d="M28 166L59 160 67 152 61 146 72 142 92 144 88 132 108 136 118 125 118 117 133 104 140 90 161 83 168 94 176 88 173 64 187 44 191 65 184 75 192 84 201 77 208 86 221 79 239 67 255 72 266 66 280 68 282 53 296 48 290 40 306 32 316 29V166Z" />
        <path d="M138 0L145 17 155 22 171 13 181 1 186 18 198 31 206 60 218 62 223 47 245 38 252 15 264 13 261 0ZM194 61L203 54 205 68 194 70Z" />
        <path d="M58 123L75 111 66 103 81 95 70 91 76 78 86 77 78 60 67 62 60 52 64 41 60 35 71 23 84 21 79 31 95 35 88 46 96 58 99 71 107 78 102 90 114 88 117 97 109 101 115 107 100 111 87 110 76 116 70 114Z" />
        <path d="M24 99L32 88 25 81 30 72 39 72 37 62 49 57 59 66 53 77 54 89 42 96Z" />
        <path
          fill="none"
          d="M130 106L142 110 150 101 161 103 161 84M119 117L138 130 145 129 165 143 153 160 155 166M151 101L147 129 165 143 180 140 189 154 212 151 215 140 197 128 215 116 212 100 218 93 213 83M215 116L235 122 245 117 264 127 280 123 297 131 316 120M212 151L233 144 264 147 280 123"
        />
      </g>
      {routes.map(([status, x, y, cx, cy]) => (
        <g key={x}>
          <path
            d={`M${x} ${y}Q${cx} ${cy} 141 92`}
            stroke={statusColor(status)}
            strokeWidth="2"
            fill="none"
          />
          <circle cx={x} cy={y} r={5} fill="white" stroke={statusColor(status)} strokeWidth={3} />
          {(status === "4xx" || status === "5xx") && (
            <g transform={`translate(${x - 12} ${y - 12}) scale(1.5)`}>
              <DecisionRing type={status === "4xx" ? "captcha" : "ban"} />
            </g>
          )}
        </g>
      ))}
      <ServerPin x={129} y={60} height={32} />
    </svg>
  )
}

export function ColorVisionPreview({
  vision,
  patternStyle,
  theme,
  scheme,
}: {
  vision: ColorVision
  patternStyle: PatternStyle
  theme: ColorTheme | undefined
  scheme: ResolvedTheme
}) {
  const prefix = useId()
  const statusMarks = httpMarks[patternStyle].byStatus
  return (
    <span
      aria-hidden="true"
      data-sample={vision}
      style={visionPalette(vision, theme, scheme).variables as CSSProperties}
      className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1.5 text-[11px] text-foreground"
    >
      <svg
        viewBox="0 0 292 90"
        preserveAspectRatio="none"
        className="h-16 w-full rounded-md bg-card p-1.5 @min-[26rem]:h-20"
      >
        <defs>
          {HTTP_CLASSES.map((status) => (
            <Pattern
              key={status}
              id={prefix + status}
              pattern={statusMarks[status].pattern}
              color={statusColor(status)}
            />
          ))}
        </defs>
        {[0, 30, 60].map((tick) => (
          <path key={tick} d={`M0 ${90 - tick}H292`} stroke="var(--border)" />
        ))}
        {buckets.map((bucket, index) =>
          HTTP_CLASSES.map((status, i) => (
            <rect
              key={index + status}
              x={2 + index * 19.5}
              width={15}
              y={90 - bucket.slice(0, i + 1).reduce((a, b) => a + b, 0)}
              height={bucket[i]}
              fill={`url(#${prefix + status})`}
            />
          )),
        )}
      </svg>
      <span className="h-16 overflow-hidden rounded-md bg-[color-mix(in_oklab,var(--chart-2)_7%,var(--background))] @min-[26rem]:h-20">
        <SampleMap />
      </span>
      <span className="col-span-2 flex flex-wrap justify-around gap-1 @min-[26rem]:col-span-1">
        {HTTP_CLASSES.map((status) => (
          <span
            key={status}
            className="flex items-center gap-1 rounded px-1 py-0.5"
            style={{
              backgroundColor: `color-mix(in oklab,${statusColor(status)} 12%, transparent)`,
            }}
          >
            <MarkKey color={statusColor(status)} mark={statusMarks[status]} />
            {status}
          </span>
        ))}
      </span>
      <span className="col-span-2 flex flex-wrap items-center justify-around gap-1 @min-[26rem]:col-span-1">
        <span className="inline-flex items-center gap-1">
          <ServerPin /> Server
        </span>
        <span className="inline-flex items-center gap-1">
          <DecisionRing type="ban" /> Ban
        </span>
        <span className="inline-flex items-center gap-1">
          <DecisionRing type="captcha" /> Captcha
        </span>
      </span>
    </span>
  )
}
