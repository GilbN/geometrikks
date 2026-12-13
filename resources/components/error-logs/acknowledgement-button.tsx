import { Check, Undo2 } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import type { ProblemSummary } from "@/lib/api"
import { useProblemAcknowledgement } from "@/lib/queries"

export function AcknowledgementButton({
  problem,
  overview = false,
  disabled = false,
}: {
  problem: Pick<ProblemSummary, "key" | "acknowledgedAt" | "ackRevision">
  overview?: boolean
  disabled?: boolean
}) {
  const { mutateAsync, isPending } = useProblemAcknowledgement()
  const undo = Boolean(problem.acknowledgedAt)

  async function save(acknowledged: boolean, ackRevision: number) {
    try {
      const state = await mutateAsync({ key: problem.key, acknowledged, ackRevision })
      if (acknowledged) {
        toast.success("Problem acknowledged across all hosts and devices", {
          action: { label: "Undo", onClick: () => void save(false, state.ackRevision) },
        })
      } else {
        toast.success("Acknowledgement undone")
      }
    } catch (error) {
      toast.error(
        error && typeof error === "object" && "status_code" in error && error.status_code === 409
          ? "This problem changed. Check its latest status."
          : "Couldn’t update the acknowledgement. Try again.",
      )
    }
  }

  return (
    <Button
      variant="outline"
      size="sm"
      className={overview ? "phone:h-11 phone:w-full" : "phone:h-11"}
      disabled={disabled}
      aria-disabled={isPending || undefined}
      aria-description="Applies to this problem across all hosts and devices"
      onClick={() => {
        if (!isPending) void save(!undo, problem.ackRevision)
      }}
    >
      {undo ? <Undo2 /> : <Check />}
      {undo ? "Undo" : "Acknowledge"}
    </Button>
  )
}
