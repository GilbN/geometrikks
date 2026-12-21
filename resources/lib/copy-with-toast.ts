import { toast, type ExternalToast } from "sonner"
import { copyText } from "./clipboard"

export async function copyWithToast(
  text: string,
  success: string,
  source: HTMLElement,
  options?: ExternalToast,
) {
  // A menu or dialog's focus trap steals the fallback textarea's selection outside it.
  const container = source.closest<HTMLElement>("[role=menu], [role=dialog]")
  if (await copyText(text, { container })) toast.success(success, options)
  else toast.error("The browser blocked the copy.", options)
}
