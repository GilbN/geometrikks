import { Home } from "lucide-react"

export function ServerPin({
  height = 20,
  x,
  y,
  className,
}: {
  height?: number
  x?: number
  y?: number
  className?: string
}) {
  return (
    <svg
      aria-hidden
      x={x}
      y={y}
      width={height * 0.75}
      height={height}
      viewBox="0 0 30 40"
      className={className}
    >
      <path
        d="M15 38.5 C 11 31.5 3 21.5 3 13 A 12 12 0 1 1 27 13 C 27 21.5 19 31.5 15 38.5 Z"
        fill="var(--background)"
        fillOpacity="0.92"
        stroke="var(--primary)"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      {/* Home glyph centered in the pin head (head center is at y=13 of 40) */}
      <Home x={8} y={6} size={14} className="text-primary" />
    </svg>
  )
}
