// Runr has no pair kerning. Diagonal strokes leave gaps where upright strokes crowd together.
const runrPairSpacing: Record<string, string> = {
  LY: "-0.035em",
  AT: "0.015em",
  TA: "0.015em",
  MU: "0.115em",
  NM: "0.115em",
  SS: "0.115em",
  UL: "0.115em",
  UR: "0.115em",
}

export function RunrLabel({ label }: { label: string }) {
  return Array.from(label, (letter, index) => {
    const letterSpacing = runrPairSpacing[label.slice(index, index + 2).toUpperCase()]
    return letterSpacing ? (
      <span key={index} style={{ letterSpacing }}>
        {letter}
      </span>
    ) : (
      letter
    )
  })
}
