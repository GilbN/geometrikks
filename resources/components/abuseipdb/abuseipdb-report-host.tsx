/** The report dialog that openAbuseIpdbReport opens, mounted once in the app shell. */
import { useCallback, useRef, useState } from "react"
import { AbuseIpdbReportDialog } from "@/components/abuseipdb/abuseipdb-report-dialog"
import { useAbuseIpdbReportRequest } from "@/lib/abuseipdb-report-request"
import { useAbuseIpdbStatus } from "@/lib/queries"

export function AbuseIpdbReportHost() {
  const reportingEnabled = useAbuseIpdbStatus().data?.reportingEnabled === true
  // The IP outlives the close so the report stays put while the dialog animates out.
  const [ip, setIp] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  // Otherwise the dialog would open again by itself once reporting comes back.
  if (open && !reportingEnabled) setOpen(false)
  const returnFocus = useRef<HTMLElement | null>(null)
  const openFor = useCallback(
    (next: string) => {
      if (!reportingEnabled) return
      returnFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null
      setIp(next)
      setOpen(true)
    },
    [reportingEnabled],
  )
  useAbuseIpdbReportRequest(openFor)
  if (ip === null || !reportingEnabled) return null
  return (
    <AbuseIpdbReportDialog ip={ip} open={open} onOpenChange={setOpen} returnFocusTo={returnFocus} />
  )
}
