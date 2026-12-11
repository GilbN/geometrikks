/** Writes to an include and exclude filter pair that keep the two lists disjoint. */
import { arrayParam } from "@/lib/url-filters"

/** Removes any value present in `picked` from `opposite`, returning undefined when empty. */
export function stripOverlap<T>(
  opposite: readonly T[] | undefined,
  picked: readonly T[] | undefined,
): T[] | undefined {
  if (!opposite?.length || !picked?.length) return arrayParam(opposite ? [...opposite] : undefined)
  const chosen = new Set(picked)
  return arrayParam(opposite.filter((value) => !chosen.has(value)))
}

/** Updates one side of an include/exclude filter pair while stripping overlapping values from the other. */
export function setDisjointPair<T>(
  include: readonly T[],
  exclude: readonly T[],
  mode: "include" | "exclude",
  values: T[],
): [T[], T[]] {
  const chosen = new Set(values)
  return mode === "include"
    ? [values, exclude.filter((entry) => !chosen.has(entry))]
    : [include.filter((entry) => !chosen.has(entry)), values]
}

/** Adds `value` to one side of a pair and drops it from the other. Returns the
 *  same two arrays when nothing changes, so a store can skip the write. */
export function addToPair<T>(
  include: T[],
  exclude: T[],
  mode: "include" | "exclude",
  value: T,
): [T[], T[]] {
  const [target, other] = mode === "include" ? [include, exclude] : [exclude, include]
  const inTarget = target.includes(value)
  const inOther = other.includes(value)
  if (inTarget && !inOther) return [include, exclude]
  const nextTarget = inTarget ? target : [...target, value]
  const nextOther = inOther ? other.filter((entry) => entry !== value) : other
  return mode === "include" ? [nextTarget, nextOther] : [nextOther, nextTarget]
}
