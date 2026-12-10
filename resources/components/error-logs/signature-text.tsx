/** The masking placeholders, such as `<ip>`, `<n>` and `<path>`. */
const PLACEHOLDER = /(<[a-z_]+>)/

/** A problem's signature with its placeholders dimmed. The text stays whole. */
export function SignatureText({ signature, className }: { signature: string; className?: string }) {
  return (
    <span className={className}>
      {signature.split(PLACEHOLDER).map((part, index) =>
        index % 2 === 1 ? (
          <span key={index} className="font-mono text-[0.9em] text-muted-foreground">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </span>
  )
}
