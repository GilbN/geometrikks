/**
 * The icon for AbuseIPDB actions, sized like a lucide icon: the hat in the
 * current text color inside a red ring and slash. The white band of the
 * drawing it comes from is a cutout here, so it reads on any background.
 */
import { useId, type SVGProps } from "react"

const SHAPE_OFFSET = "translate(-16.984 -331)"

export function AbuseIpdbIcon(props: SVGProps<SVGSVGElement>) {
  const bandMask = useId()
  return (
    <svg
      width={24}
      height={24}
      viewBox="0 0 162.18244 162.18244"
      fill="currentColor"
      aria-hidden
      {...props}
    >
      <mask id={bandMask}>
        <rect width="100%" height="100%" fill="white" />
        <path
          transform={SHAPE_OFFSET}
          d="m46.948 406.03c35.516 22.319 94.071 8.5478 96.47-2.3744 3.3597 3.799 0 14.246 0 14.246-15.358 19.945-89.751 15.671-97.91 1.4246-0.95991-3.799 0.9599-11.872 1.4399-13.296z"
          fill="black"
        />
      </mask>
      {/* The mask sits on an untransformed group: on the shifted path its rect would miss the shape. */}
      <g mask={`url(#${bandMask})`}>
        <path
          transform={SHAPE_OFFSET}
          fillRule="evenodd"
          d="m48.388 396.53c0.9599-4.2739 1.9198-33.716 10.559-33.241 30.717 0.94974 62.394-30.867 85.432 39.89 71.033 33.241 4.9391 59.953-51.295 57.579-55.567-2.3264-103.01-42.383-44.696-64.227z"
        />
      </g>
      <g transform={SHAPE_OFFSET}>
        <path
          transform="matrix(1.0215 0 0 .99183 -1.0406 3.2411)"
          fillRule="evenodd"
          d="m48.388 396.53c-30.511 40.982-1.0945 30.276 44.696 64.228-55.567-2.3264-103.01-42.383-44.696-64.227z"
        />
      </g>
      <circle
        cx="81.091"
        cy="81.091"
        r="75.091"
        fill="none"
        stroke="currentColor"
        strokeWidth={12}
        className="stroke-destructive"
      />
      <path
        d="m26.794 25.237 105.89 112.79"
        fill="none"
        stroke="currentColor"
        strokeWidth={12}
        className="stroke-destructive"
      />
    </svg>
  )
}
