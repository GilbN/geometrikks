import { beforeEach, describe, expect, it, vi } from "vite-plus/test"
import {
  armStepsAfterMore,
  claimInstallToast,
  detectSafariPath,
  dismissInstallNotice,
  getInstallNoticeState,
  initInstallNotice,
  install,
  installEntryShown,
  noticeEligible,
  phoneNoticePath,
  resetInstallNoticeForTests,
  subscribeInstallNotice,
  takeStepsAfterMore,
  toastShouldClose,
  type InstallEnv,
  type InstallNoticeState,
} from "./install-notice"

const IPHONE_SAFARI_26 =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1"
const IPHONE_SAFARI_18 = IPHONE_SAFARI_26.replace("Version/26.0", "Version/18.6")
const IPHONE_CHROME =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1"
const IPHONE_GOOGLE_APP =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) GSA/350.0.0 Version/26.0 Mobile/15E148 Safari/604.1"
const IPHONE_WEB_VIEW =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148"
const MAC_SAFARI_26 =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15"
const MAC_SAFARI_18 = MAC_SAFARI_26.replace("Version/26.1", "Version/18.6")
const MAC_CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36"
const MAC_EDGE = `${MAC_CHROME} Edg/142.0.0.0`
const MAC_FIREFOX =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:150.0) Gecko/20100101 Firefox/150.0"
const WINDOWS_CHROME =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36"

function mapStorage(): InstallEnv["storage"] & { values: Map<string, string> } {
  const values = new Map<string, string>()
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
  }
}

function fakeEnv(overrides: Partial<InstallEnv> = {}): InstallEnv {
  return {
    userAgent: WINDOWS_CHROME,
    maxTouchPoints: 0,
    secure: true,
    standalone: false,
    storage: mapStorage(),
    target: new EventTarget(),
    nativeInstall: null,
    ...overrides,
  }
}

type Outcome = "accepted" | "dismissed"

function firePrompt(
  target: EventTarget,
  options: {
    outcome?: Outcome
    userChoice?: Promise<{ outcome: Outcome }>
    promptRejects?: boolean
  } = {},
) {
  const event = new Event("beforeinstallprompt", { cancelable: true }) as Event & {
    prompt: ReturnType<typeof vi.fn>
    userChoice: Promise<{ outcome: Outcome }>
  }
  event.prompt = vi.fn(() =>
    options.promptRejects
      ? Promise.reject(new DOMException("x", "NotAllowedError"))
      : Promise.resolve(),
  )
  event.userChoice =
    options.userChoice ?? Promise.resolve({ outcome: options.outcome ?? "accepted" })
  target.dispatchEvent(event)
  return event
}

function state(): InstallNoticeState {
  return getInstallNoticeState()
}

beforeEach(() => {
  resetInstallNoticeForTests()
  vi.restoreAllMocks()
})

describe("detectSafariPath", () => {
  it.each([
    ["iPhone Safari 26", IPHONE_SAFARI_26, 5, "ios-safari"],
    ["iPhone Safari 18", IPHONE_SAFARI_18, 5, null],
    ["iPhone Chrome", IPHONE_CHROME, 5, null],
    ["iPhone Google app", IPHONE_GOOGLE_APP, 5, null],
    ["iPhone in-app web view", IPHONE_WEB_VIEW, 5, null],
    ["Mac Safari 26", MAC_SAFARI_26, 0, "mac-safari"],
    ["Mac Safari 18", MAC_SAFARI_18, 0, null],
    ["iPad Safari with a Mac user agent", MAC_SAFARI_26, 5, null],
    ["Mac Chrome", MAC_CHROME, 0, null],
    ["Mac Edge", MAC_EDGE, 0, null],
    ["Mac Firefox", MAC_FIREFOX, 0, null],
    ["Windows Chrome", WINDOWS_CHROME, 0, null],
  ])("%s", (_name, userAgent, touchPoints, expected) => {
    expect(detectSafariPath(userAgent, touchPoints)).toBe(expected)
  })
})

describe("initInstallNotice", () => {
  it("path is none until beforeinstallprompt fires, then chromium", () => {
    const env = fakeEnv()
    initInstallNotice(env)
    expect(state().path).toBe("none")

    const event = firePrompt(env.target)
    expect(event.defaultPrevented).toBe(true)
    expect(state().path).toBe("chromium")
  })

  it("safari path wins over beforeinstallprompt", () => {
    const env = fakeEnv({ userAgent: IPHONE_SAFARI_26, maxTouchPoints: 5 })
    initInstallNotice(env)
    firePrompt(env.target)
    expect(state().path).toBe("ios-safari")
  })

  it("insecure context is none", () => {
    const env = fakeEnv({ userAgent: MAC_SAFARI_26, secure: false })
    initInstallNotice(env)
    expect(state().path).toBe("none")
    firePrompt(env.target)
    expect(state().path).toBe("none")
  })

  it("standalone is none", () => {
    const env = fakeEnv({ userAgent: IPHONE_SAFARI_26, maxTouchPoints: 5, standalone: true })
    initInstallNotice(env)
    expect(state().path).toBe("none")
  })

  it("appinstalled marks installed", () => {
    const env = fakeEnv()
    initInstallNotice(env)
    env.target.dispatchEvent(new Event("appinstalled"))
    expect(state().installed).toBe(true)
  })
})

describe("install", () => {
  it("uses navigator.install and marks installed on resolve", async () => {
    const nativeInstall = vi.fn(() => Promise.resolve())
    const env = fakeEnv({ nativeInstall })
    initInstallNotice(env)
    const event = firePrompt(env.target)

    await install()
    expect(nativeInstall).toHaveBeenCalledTimes(1)
    expect(event.prompt).not.toHaveBeenCalled()
    expect(state().installed).toBe(true)
  })

  it("keeps the path after AbortError", async () => {
    const nativeInstall = vi.fn(() => Promise.reject(new DOMException("x", "AbortError")))
    const env = fakeEnv({ nativeInstall })
    initInstallNotice(env)
    firePrompt(env.target)

    await install()
    expect(state()).toMatchObject({ path: "chromium", installed: false })
    await install()
    expect(nativeInstall).toHaveBeenCalledTimes(2)
  })

  it("after a hard failure, the next click uses prompt", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const nativeInstall = vi.fn(() => Promise.reject(new DOMException("x", "DataError")))
    const env = fakeEnv({ nativeInstall })
    initInstallNotice(env)
    const event = firePrompt(env.target)

    await install()
    expect(event.prompt).not.toHaveBeenCalled()
    expect(state().path).toBe("chromium")

    await install()
    expect(nativeInstall).toHaveBeenCalledTimes(1)
    expect(event.prompt).toHaveBeenCalledTimes(1)
  })

  it("prompt accepted marks installed", async () => {
    const env = fakeEnv()
    initInstallNotice(env)
    firePrompt(env.target, { outcome: "accepted" })
    await install()
    expect(state().installed).toBe(true)
  })

  it("prompt dismissed makes the path none", async () => {
    const env = fakeEnv()
    initInstallNotice(env)
    firePrompt(env.target, { outcome: "dismissed" })
    await install()
    expect(state()).toMatchObject({ path: "none", installed: false })
  })

  it("prompt rejected restores the event", async () => {
    const env = fakeEnv()
    initInstallNotice(env)
    const event = firePrompt(env.target, { promptRejects: true })

    await install()
    expect(state().path).toBe("chromium")
    await install()
    expect(event.prompt).toHaveBeenCalledTimes(2)
  })

  it("a replacement event survives a pending userChoice", async () => {
    const env = fakeEnv()
    initInstallNotice(env)
    let choose: (choice: { outcome: Outcome }) => void = () => {}
    firePrompt(env.target, { userChoice: new Promise((resolve) => (choose = resolve)) })

    const pending = install()
    const replacement = firePrompt(env.target)
    choose({ outcome: "dismissed" })
    await pending

    expect(state().path).toBe("chromium")
    await install()
    expect(replacement.prompt).toHaveBeenCalledTimes(1)
  })

  it("opens the steps on the Safari paths", async () => {
    initInstallNotice(fakeEnv({ userAgent: MAC_SAFARI_26 }))
    await install()
    expect(state().steps).toBe("mac")
  })
})

describe("storage", () => {
  it("dismiss persists and hides", () => {
    const storage = mapStorage()
    initInstallNotice(fakeEnv({ storage }))
    dismissInstallNotice()
    expect(state().dismissed).toBe(true)

    resetInstallNoticeForTests()
    initInstallNotice(fakeEnv({ storage }))
    expect(state().dismissed).toBe(true)
  })

  it("dismiss works when localStorage throws", () => {
    const throwing = {
      getItem: () => {
        throw new Error("blocked")
      },
      setItem: () => {
        throw new Error("blocked")
      },
    }
    initInstallNotice(fakeEnv({ storage: throwing }))
    expect(state().dismissed).toBe(false)
    dismissInstallNotice()
    expect(state().dismissed).toBe(true)
  })

  it("claimInstallToast returns true once, and false after a reload once the key is set", () => {
    const storage = mapStorage()
    initInstallNotice(fakeEnv({ storage }))
    expect(claimInstallToast()).toBe(true)
    expect(claimInstallToast()).toBe(false)

    resetInstallNoticeForTests()
    initInstallNotice(fakeEnv({ storage }))
    expect(claimInstallToast()).toBe(false)
  })

  it("claiming the toast does not notify listeners", () => {
    initInstallNotice(fakeEnv())
    const listener = vi.fn()
    subscribeInstallNotice(listener)
    claimInstallToast()
    expect(listener).not.toHaveBeenCalled()
  })
})

describe("eligibility", () => {
  const shown: InstallNoticeState = {
    path: "chromium",
    installed: false,
    dismissed: false,
    steps: null,
  }

  it("noticeEligible", () => {
    expect(noticeEligible(shown, false)).toBe(true)
    expect(noticeEligible({ ...shown, path: "none" }, false)).toBe(false)
    expect(noticeEligible({ ...shown, installed: true }, false)).toBe(false)
    expect(noticeEligible({ ...shown, dismissed: true }, false)).toBe(false)
    expect(noticeEligible(shown, true)).toBe(false)
  })

  it("toastShouldClose", () => {
    expect(toastShouldClose(shown, false, true)).toBe(false)
    expect(toastShouldClose(shown, true, true)).toBe(true)
    expect(toastShouldClose({ ...shown, installed: true }, false, true)).toBe(true)
    expect(toastShouldClose({ ...shown, path: "none" }, false, true)).toBe(true)
    expect(toastShouldClose({ ...shown, dismissed: true }, false, true)).toBe(true)
    expect(toastShouldClose(shown, false, false)).toBe(true)
    expect(toastShouldClose({ ...shown, path: "mac-safari" }, false, true)).toBe(true)
  })

  it("the toast stays open after it is claimed", () => {
    initInstallNotice(fakeEnv({ userAgent: IPHONE_SAFARI_26, maxTouchPoints: 5 }))
    expect(claimInstallToast()).toBe(true)
    expect(toastShouldClose(state(), false, true)).toBe(false)
  })

  it("phoneNoticePath", () => {
    expect(phoneNoticePath("chromium")).toBe(true)
    expect(phoneNoticePath("ios-safari")).toBe(true)
    expect(phoneNoticePath("mac-safari")).toBe(false)
    expect(phoneNoticePath("none")).toBe(false)
  })

  it("installEntryShown ignores dismissal", () => {
    expect(installEntryShown({ ...shown, dismissed: true })).toBe(true)
    expect(installEntryShown({ ...shown, installed: true })).toBe(false)
    expect(installEntryShown({ ...shown, path: "none" })).toBe(false)
  })
})

describe("steps after More", () => {
  it("takeStepsAfterMore returns true once after armStepsAfterMore", () => {
    expect(takeStepsAfterMore()).toBe(false)
    armStepsAfterMore()
    expect(takeStepsAfterMore()).toBe(true)
    expect(takeStepsAfterMore()).toBe(false)
  })
})
