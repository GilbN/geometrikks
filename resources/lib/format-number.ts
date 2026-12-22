const formatter = new Intl.NumberFormat()

/**
 * Format a number with locale-aware thousand separators.
 */
export function formatNumber(value: number): string {
  return formatter.format(value)
}
