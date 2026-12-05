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

/**
 * Centred moving average, for display only.
 *
 * The buckets behind the sparkline count one second each, and traffic does
 * not arrive one request per second - it arrives in bursts, so the raw series
 * is a comb of spikes and zeroes that says nothing about the rhythm. Averaging
 * over a few seconds shows the shape the spikes are made of. Edge samples
 * average over the window they have.
 */
export function smooth(values: readonly number[], window = 5): number[] {
  if (window <= 1 || values.length === 0) return [...values]
  const half = Math.floor(window / 2)
  const smoothed: number[] = []

  for (let index = 0; index < values.length; index += 1) {
    const from = Math.max(0, index - half)
    const to = Math.min(values.length - 1, index + half)
    let sum = 0
    for (let sample = from; sample <= to; sample += 1) sum += values[sample]
    smoothed.push(sum / (to - from + 1))
  }

  return smoothed
}
