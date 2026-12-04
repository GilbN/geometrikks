import { errorLogsNavState } from "@/lib/phone-nav"
import { useErrorLogStatusQuery } from "@/lib/queries"

export { ERROR_LOGS_STATUS_KEY } from "@/lib/queries"
export { errorLogsVisible } from "@/lib/phone-nav"

export function useErrorLogsStatus(): { visible: boolean; newCount: number | null } {
  const { data, isError } = useErrorLogStatusQuery()
  return errorLogsNavState(data, isError)
}
