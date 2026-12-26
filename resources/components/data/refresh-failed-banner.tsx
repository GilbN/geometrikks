import { ErrorBanner } from "@/components/error-banner"
import { cn } from "@/lib/utils"

/** Shown with data that is still loaded after its latest refresh failed. */
export function RefreshFailedBanner({ className }: { className?: string }) {
  return (
    <ErrorBanner
      role="status"
      title="Refresh failed. Showing the last result."
      className={cn("px-3 py-2 text-xs", className)}
    />
  )
}
