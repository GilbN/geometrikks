import { renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"

/**
 * Asks the live feeder for `count` of the attacker's requests at `rate` a second. The feeder reads every
 * `*.json` it finds, so the order is written under another name and renamed into place whole.
 */
export function burst(dir: string, ip: string, count: number, rate: number): void {
  const pending = join(dir, `${ip}.json.part`)
  writeFileSync(pending, JSON.stringify({ count, rate }))
  renameSync(pending, join(dir, `${ip}.json`))
}
