export type SparklineBaseline = "zero" | "low"

/** Fraction of the lowest value the "low" scale starts from, so a steady
 *  rate still shows its rises and dips. */
const LOW_FLOOR = 0.8

/** Points for a sparkline in a width x height box, one pixel in from the top
 *  and bottom edges. */
export function sparklinePoints(
  values: readonly number[],
  baseline: SparklineBaseline,
  width: number,
  height: number,
): Array<readonly [number, number]> {
  const bottom = height - 1
  const span = height - 2
  const step = values.length > 1 ? width / (values.length - 1) : 0
  const toPoint = (y: number, index: number) => [index * step, y] as const

  if (baseline === "zero") {
    const peak = Math.max(1, ...values)
    return values.map((value, index) => toPoint(bottom - (value / peak) * span, index))
  }

  const low = Math.min(...values)
  const high = Math.max(...values)
  if (high === low) {
    const flat = high === 0 ? bottom : height / 2
    return values.map((_value, index) => toPoint(flat, index))
  }
  const floor = low * LOW_FLOOR
  return values.map((value, index) =>
    toPoint(bottom - ((value - floor) / (high - floor)) * span, index),
  )
}
