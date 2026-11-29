/** The report dialog that openAbuseIpdbReport opens, mounted once in the app shell. */
import { useCallback, useState } from "react"
import { AbuseIpdbReportDialog } from "@/components/abuseipdb/abuseipdb-report-dialog"
import { useAbuseIpdbReportRequest } from "@/lib/abuseipdb-report-request"
import { useAbuseIpdbStatus } from "@/lib/queries"

export function AbuseIpdbReportHost() {
  const reportingEnabled = useAbuseIpdbStatus().data?.reportingEnabled === true
  // The IP outlives the close so the report stays put while the dialog animates out.
  const [ip, setIp] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const openFor = useCallback((next: string) => {
    setIp(next)
    setOpen(true)
  }, [])
  useAbuseIpdbReportRequest(openFor)
  if (ip === null || !reportingEnabled) return null
  return <AbuseIpdbReportDialog ip={ip} open={open} onOpenChange={setOpen} />
}
