import type { FillRequestAnswer } from "./background"
import { fillLogin } from "./lib/fill"

/**
 * The one script Even runs inside web pages. It looks for sign-in fields; when the
 * vault holds a login for the site, it puts Even's bar above the page.
 *
 * It knows nothing from the vault. The bar is a page of the extension in a frame
 * (pill.html), which the site can neither read nor press. Only when its button is
 * pressed does the background hand this script the one login for this very site,
 * to type into the fields.
 */
;(() => {
  const scope = globalThis as { evenContent?: boolean }
  if (scope.evenContent || window.top !== window) return
  scope.evenContent = true

  let host: HTMLElement | null = null
  let frame: HTMLIFrameElement | null = null
  let dismissed = false
  let asking = false
  /** What the page looked like when the background was last asked. */
  let asked = ""

  const visible = (input: HTMLInputElement) => {
    const box = input.getBoundingClientRect()
    return !input.disabled && box.width > 8 && box.height > 8 && getComputedStyle(input).visibility !== "hidden"
  }
  const hasFields = () =>
    Array.from(document.querySelectorAll<HTMLInputElement>('input[type="password"], input[autocomplete~="username"]')).some(visible)

  function unmount() {
    host?.remove()
    host = frame = null
  }

  function mount() {
    host = document.createElement("even-bar")
    host.style.cssText = "display: block !important; position: fixed !important; top: 0 !important; left: 0 !important; z-index: 2147483647 !important;"
    // Closed, so the page's own scripts and styles don't reach in.
    const root = host.attachShadow({ mode: "closed" })
    frame = document.createElement("iframe")
    frame.title = "Even"
    frame.src = chrome.runtime.getURL("pill.html")
    // color-scheme matches the frame's own page, or the browser would paint it a solid backdrop.
    frame.style.cssText =
      "position: fixed; top: 0; left: 50%; transform: translateX(-50%); width: min(440px, 100vw); height: 0; border: 0; margin: 0; padding: 0; background: transparent; color-scheme: light; z-index: 2147483647;"
    root.append(frame)
    document.documentElement.append(host)
  }

  /** Shows or takes away the bar, by asking the background whether this site has a login. */
  async function check(always: boolean) {
    if (dismissed || asking) return
    const fields = hasFields()
    const now = `${location.href} ${fields}`
    if (!always && now === asked) return
    asked = now
    if (!fields) return unmount()
    asking = true
    try {
      const answer = (await chrome.runtime.sendMessage({ type: "page-check" })) as { show?: boolean } | undefined
      if (!answer?.show) unmount()
      else if (!host && !dismissed) mount()
    } catch {
      // The extension was updated or removed while this page stayed open.
      unmount()
    } finally {
      asking = false
    }
  }

  chrome.runtime.onMessage.addListener((message: { type?: string; height?: number; dismiss?: boolean }, sender, respond) => {
    if (sender.id !== chrome.runtime.id) return
    if (message.type === "even-pill-size" && frame) frame.style.height = `${Number(message.height) || 0}px`
    if (message.type === "even-pill-close") {
      dismissed = message.dismiss === true
      unmount()
    }
    if (message.type === "even-fill") {
      chrome.runtime.sendMessage({ type: "fill-request" }).then(
        (answer: FillRequestAnswer | undefined) =>
          respond(!answer || "failed" in answer ? (answer ?? { failed: "locked" }) : fillLogin(answer.host, answer.username, answer.password, answer.submit)),
        () => respond({ failed: "locked" })
      )
      return true
    }
  })

  let timer = 0
  const soon = () => {
    clearTimeout(timer)
    timer = window.setTimeout(() => void check(false), 400)
  }
  new MutationObserver(soon).observe(document.documentElement, { childList: true, subtree: true })
  // Back on this tab: the vault may have been opened or locked in the meantime.
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && void check(true))
  window.addEventListener("focus", () => void check(true))
  void check(true)
})()
