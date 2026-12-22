import { z } from "zod"
import { HTTP_CLASSES } from "./color-vision"
import { statusClass } from "./live-traffic/classify"

export const statusValue = z.union([z.number().int(), z.enum(HTTP_CLASSES)])
export type StatusValue = z.infer<typeof statusValue>

type StatusLists = { statusCodes: StatusValue[]; statusCodesExclude: StatusValue[] }

export function quickStatus({ statusCodes, statusCodesExclude }: StatusLists) {
  if (statusCodesExclude.length > 0) return ""
  if (statusCodes.length === 0) return "All"
  const [first] = statusCodes
  return statusCodes.length === 1 && (first === "4xx" || first === "5xx") ? first : ""
}

function covers(group: StatusValue, code: StatusValue) {
  return typeof code === "number" && group === statusClass(code)
}

export function statusList(values: StatusValue[], previous: StatusValue[] = []) {
  // Native select reports DOM order. A new code replaces its class.
  // If both arrive together, the class wins.
  const unique = [...new Set(values)]
  const added = unique.filter((value) => !previous.includes(value))
  const kept = unique.filter(
    (value) => !previous.includes(value) || !added.some((code) => covers(value, code)),
  )
  const classes = kept.filter((value) => typeof value === "string")
  return kept.filter((code) => !classes.some((group) => covers(group, code)))
}

export function statusSelection(
  previous: StatusLists,
  include: StatusValue[],
  exclude: StatusValue[],
): StatusLists {
  const included = statusList(include, previous.statusCodes)
  const excluded = statusList(exclude, previous.statusCodesExclude)
  // Only a new choice can override the other list. A shared link may already contain both.
  const addedCodes = included.filter((code) => !previous.statusCodes.includes(code))
  const addedGroups = excluded.filter((group) => !previous.statusCodesExclude.includes(group))
  return {
    statusCodes: included.filter((code) => !addedGroups.some((group) => covers(group, code))),
    statusCodesExclude: excluded.filter((group) => !addedCodes.some((code) => covers(group, code))),
  }
}
