/** Rows use the copy actions. Only the detail panel can offer map and IP actions. */

export type LineMenuItem =
  | { kind: "copyRawLine" | "copyMessage"; label: string; text: string }
  | { kind: "separator" }
  | { kind: "showOnMap"; label: string; ip: string }
  /** The IP actions menu's own items for the client: mute, ban and report. */
  | { kind: "ipActions"; ip: string }

export function lineMenuItems(line: {
  message: string
  rawLine: string
  clientIp: string | null
}): LineMenuItem[] {
  const items: LineMenuItem[] = [
    { kind: "copyRawLine", label: "Copy raw line", text: line.rawLine },
    { kind: "copyMessage", label: "Copy message", text: line.message },
  ]
  if (!line.clientIp) return items
  return [
    ...items,
    { kind: "separator" },
    { kind: "showOnMap", label: "Show on map", ip: line.clientIp },
    { kind: "ipActions", ip: line.clientIp },
  ]
}
