import { describe, expect, it } from "vite-plus/test"
import { requestTableSearch, takeTableSearch } from "@/lib/table-search-request"

describe("table search requests", () => {
  it("takes a request made before the table mounts", () => {
    requestTableSearch("reports", "3.5.140.2")
    expect(takeTableSearch("reports")).toBe("3.5.140.2")
    expect(takeTableSearch("reports")).toBeNull()
  })

  it("keeps targets apart", () => {
    requestTableSearch("decisions", "198.51.100.0/24")
    expect(takeTableSearch("alerts")).toBeNull()
    expect(takeTableSearch("decisions")).toBe("198.51.100.0/24")
  })

  it("lets a request lapse after 15 seconds", () => {
    requestTableSearch("alerts", "203.0.113.9")
    expect(takeTableSearch("alerts", Date.now() + 15_000)).toBeNull()
  })
})
