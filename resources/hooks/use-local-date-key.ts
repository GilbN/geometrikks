/**
 * The browser's local date as `YYYY-MM-DD`, which changes at local midnight
 * while the page stays open.
 */
import { useEffect, useState } from "react"
import { localDateKey } from "@/lib/security-summary"

export function useLocalDateKey(): string {
  const [key, setKey] = useState(() => localDateKey(new Date()))
  useEffect(() => {
    let timer: number | undefined
    const check = () => setKey(localDateKey(new Date()))
    const arm = () => {
      const now = new Date()
      const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
      // A timer can fire a few milliseconds early, so it checks the date again after.
      timer = window.setTimeout(
        () => {
          check()
          arm()
        },
        next.getTime() - now.getTime() + 50,
      )
    }
    arm()
    // A sleeping laptop holds the timer back; waking up checks the date at once.
    document.addEventListener("visibilitychange", check)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener("visibilitychange", check)
    }
  }, [])
  return key
}
