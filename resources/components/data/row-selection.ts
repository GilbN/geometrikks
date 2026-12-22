export type RowKey = string | number
export interface Selection {
  keys: ReadonlySet<RowKey>
  anchor: RowKey | null
}

export const emptySelection: Selection = { keys: new Set(), anchor: null }

export function toggleRow(
  selection: Selection,
  page: RowKey[],
  target: RowKey,
  shift: boolean,
): Selection {
  const keys = new Set(selection.keys)
  const start = shift && selection.anchor !== null ? page.indexOf(selection.anchor) : -1
  const end = page.indexOf(target)
  if (end < 0) return selection
  const range = start < 0 ? [target] : page.slice(Math.min(start, end), Math.max(start, end) + 1)
  const remove = keys.has(target)
  for (const key of range) {
    if (remove) keys.delete(key)
    else keys.add(key)
  }
  return { keys, anchor: target }
}

export function retainPage(selection: Selection, page: RowKey[]): Selection {
  const present = new Set(page)
  const keys = new Set([...selection.keys].filter((key) => present.has(key)))
  const anchor =
    selection.anchor !== null && present.has(selection.anchor) ? selection.anchor : null
  return keys.size === selection.keys.size && anchor === selection.anchor
    ? selection
    : { keys, anchor }
}
