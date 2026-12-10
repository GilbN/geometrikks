/**
 * Opens the AbuseIPDB report dialog for an IP from code outside React, such
 * as a toast's action. The app shell mounts the one dialog that answers.
 */
import { useEffect } from "react"

const EVENT = "open"
const events = new EventTarget()

export function openAbuseIpdbReport(ip: string): void {
  events.dispatchEvent(new CustomEvent<string>(EVENT, { detail: ip }))
}

/** Calls `open` for every request. `open` must be stable. */
export function useAbuseIpdbReportRequest(open: (ip: string) => void): void {
  useEffect(() => {
    const listener = (event: Event) => open((event as CustomEvent<string>).detail)
    events.addEventListener(EVENT, listener)
    return () => events.removeEventListener(EVENT, listener)
  }, [open])
}
