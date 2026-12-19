export type BadgeWidth = { full: number; short: number }

function fits(widths: number[], width: number, gap: number) {
  let used = 0
  let second = false
  for (const size of widths) {
    if (size > width) return false
    if (used && used + gap + size > width) {
      if (second) return false
      second = true
      used = 0
    }
    used += (used ? gap : 0) + size
  }
  return true
}

// At most ten badges, only some with short forms. Try the full wording first,
// then shorten as few as possible without displacing a higher priority badge.
export function badgeLayout(
  badges: BadgeWidth[],
  width: number,
  gap: number,
  more: number,
  plus: number,
) {
  const full = badges.map((b) => b.full)
  if (badges.length <= 1 || fits(full, width, gap)) return null

  for (let count = badges.length - 1; count > 0; count--) {
    const variants = badges
      .slice(0, count)
      .map((_, i) => i)
      .filter((i) => badges[i].short < badges[i].full)
    for (const toggle of [more, plus]) {
      let best: number[] | undefined
      for (let mask = 0; mask < 2 ** variants.length; mask++) {
        const short = variants.filter((_, bit) => mask & (1 << bit))
        if (best && best.length <= short.length) continue
        const sizes = full.slice(0, count)
        for (const i of short) sizes[i] = badges[i].short
        if (fits([...sizes, toggle], width, gap)) best = short
      }
      if (best) return { count, short: best, compact: toggle === plus }
    }
  }
  return { count: 1, short: [0], compact: true }
}
