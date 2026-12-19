import type { FillRequestAnswer } from "./background"
import type { PasskeyAnswer } from "./passkeys"
import { codeFields, fillLogin, wanted } from "./lib/fill"
import { inGoogleFrame, pressedProvider, providerButtons } from "./lib/providers"

/**
 * The one script Even runs inside web pages. It looks for sign-in fields; when the
 * vault holds a login for the site, or is locked and may hold one, it puts Even's
 * bar above the page.
 *
 * It knows nothing from the vault. The bar is a page of the extension in a frame
 * (pill.html), which the site can neither read nor press. Only when its button is
 * pressed does the background hand this script the one login for this very site,
 * to type into the fields. A two-factor code asked for right after that is part of
 * the same sign-in and comes without a second press; the secret behind it never does.
 *
 * A site that asks for a passkey does so in its own world (passkeys.ts); this
 * script carries the question to the background and the answer back. What you
 * choose is chosen in the bar, and the app signs.
 *
 * It also tells the background what you signed in with here, so Even can offer to
 * save a login it doesn't have yet. That is what you typed into this page; nothing
 * comes back but whether there is an offer to show. The same goes for a press on
 * "Sign in with Google": it tells which provider that was, never an account.
 */
;(() => {
  const scope = globalThis as { evenContent?: boolean }
  if (scope.evenContent || window.top !== window) return
  scope.evenContent = true

  let host: HTMLElement | null = null
  let frame: HTMLIFrameElement | null = null
  /** Which bar is up: the site's logins, their two-factor codes, an offer to save one, or a locked vault's offer to open, a passkey. */
  let mode: string | null = null
  /** The bar you closed on this page; the other kind may still come. */
  let dismissed: string | null = null
  let asking = false
  /** What the page looked like when the background was last asked. */
  let asked = ""
  /** The passkey question of this page that has no answer yet. */
  let passkey: string | null = null
  /** It came without a press: the page only says it would take one. */
  let unasked = false
  let again = false
  let settling = 0

  const visible = (input: HTMLInputElement) => {
    const box = input.getBoundingClientRect()
    return !input.disabled && box.width > 8 && box.height > 8 && getComputedStyle(input).visibility !== "hidden"
  }
  const hasFields = (code: HTMLInputElement[]) =>
    Array.from(document.querySelectorAll<HTMLInputElement>('input[type="password"], input[autocomplete~="username"]')).some(
      (input) => visible(input) && !code.includes(input)
    )

  function unmount() {
    host?.remove()
    host = frame = null
    mode = null
  }

  function mount(show: string) {
    host = document.createElement("even-bar")
    host.style.cssText = "display: block !important; position: fixed !important; top: 0 !important; left: 0 !important; z-index: 2147483647 !important;"
    // Closed, so the page's own scripts and styles don't reach in.
    const root = host.attachShadow({ mode: "closed" })
    frame = document.createElement("iframe")
    frame.title = "Even"
    // The bar is dark when the computer is; only out here can that be asked (see pill.css).
    const about = [matchMedia("(prefers-color-scheme: dark)").matches && "dark", ["code", "passkey", "through"].includes(show) && show].filter(Boolean)
    frame.src = `${chrome.runtime.getURL("pill.html")}#${about.join(",")}`
    // color-scheme matches the frame's own page, or the browser would paint it a solid backdrop.
    frame.style.cssText =
      "position: fixed; top: 0; left: 50%; transform: translateX(-50%); width: min(440px, 100vw); height: 0; border: 0; margin: 0; padding: 0; background: transparent; color-scheme: light; z-index: 2147483647;"
    root.append(frame)
    document.documentElement.append(host)
  }

  /** Shows or takes away the bar, by asking the background whether this site has a login. */
  async function check(always: boolean, settled = false) {
    if (asking) return void (again ||= always)
    const codes = codeFields()
    const code = codes.length > 0
    const fields = hasFields(codes)
    const providers = Array.from(providerButtons(fields).keys())
    const now = `${location.href} ${fields} ${code} ${providers.join()}`
    if (!always && now === asked) return
    asked = now
    asking = true
    try {
      const answer = (await chrome.runtime.sendMessage({ type: "page-check", fields, code, providers, settled, passkey })) as { show?: string | null; later?: boolean } | undefined
      // Signed in through a provider, it seems: see whether the page stays this way.
      if (answer?.later) {
        clearTimeout(settling)
        settling = window.setTimeout(() => document.hasFocus() && void check(true, true), 1500)
      }
      const show = answer?.show ?? null
      if (show === mode) return
      unmount()
      if (show && show !== dismissed) {
        mount(show)
        mode = show
      }
    } catch {
      // The extension was updated or removed while this page stayed open.
      unmount()
    } finally {
      asking = false
      if (again) {
        again = false
        void check(true)
      }
    }
  }

  const tellPage = (answer: PasskeyAnswer) => document.dispatchEvent(new CustomEvent("even-passkey-answer", { detail: JSON.stringify(answer) }))

  document.addEventListener("even-passkey-ask", (event) => {
    let question: { id?: unknown; conditional?: unknown }
    try {
      question = JSON.parse(String((event as CustomEvent).detail))
    } catch {
      return
    }
    const id = String(question?.id)
    // A newer question takes the place of one that still waits.
    if (passkey && passkey !== id) tellPage({ id: passkey, native: true })
    passkey = id
    unasked = question.conditional === true
    if (dismissed === "passkey") dismissed = null
    const toBrowser = () => {
      if (passkey === id) passkey = null
      tellPage({ id, native: true })
    }
    chrome.runtime.sendMessage({ type: "passkey-ask", question }).then((answer: { take?: boolean } | undefined) => {
      if (!answer?.take) return toBrowser()
      if (!unasked) tellPage({ id, shown: true })
      void check(true)
    }, toBrowser)
  })
  document.addEventListener("even-passkey-cancel", (event) => {
    const id = String((event as CustomEvent).detail)
    if (passkey !== id) return
    passkey = null
    chrome.runtime.sendMessage({ type: "passkey-cancel", id }).then(
      () => check(true),
      () => {}
    )
  })

  chrome.runtime.onMessage.addListener((message: { type?: string; height?: number; dismiss?: boolean; answer?: PasskeyAnswer }, sender, respond) => {
    if (sender.id !== chrome.runtime.id) return
    if (message.type === "even-recheck") void check(true)
    if (message.type === "even-pill-size" && frame) frame.style.height = `${Number(message.height) || 0}px`
    if (message.type === "even-pill-close") {
      // With no passkey asked for, that bar stood in for the one with the site's logins.
      if (message.dismiss === true) dismissed = mode === "passkey" && unasked ? "logins" : mode
      unmount()
    }
    if (message.type === "even-passkey-done" && message.answer && message.answer.id === passkey) {
      passkey = null
      tellPage(message.answer)
    }
    if (message.type === "even-fill") {
      chrome.runtime
        .sendMessage({ type: "fill-request", ...wanted() })
        .then(async (answer: FillRequestAnswer | undefined) => {
          if (!answer || "failed" in answer) return respond(answer ?? { failed: "locked" })
          const result = await fillLogin(answer)
          respond(result)
          // Still asked for a little later: the code was refused, so the bar offers the next one.
          if (answer.submit && "code" in result && result.code) window.setTimeout(() => codeFields().length && void check(true), 5000)
        })
        .catch(() => respond({ failed: "locked" }))
      return true
    }
  })

  /** What was last reported, so one sign-in is reported once. */
  let reported = ""
  /** When a provider's button was last pressed. */
  let through = 0

  /** You are signing in with Google, or another: Even may keep that with the login. */
  function pressed(provider: string) {
    through = Date.now()
    chrome.runtime.sendMessage({ type: "page-provider", provider }).catch(() => {})
  }

  /** You are signing in: tell the background what with, in case the vault doesn't have it. */
  function capture() {
    // That press was on a provider's button: what stands in the fields is not what signs in.
    if (Date.now() - through < 1000) return
    // A two-factor code is no password, also where its field hides what you type.
    const codes = codeFields()
    const inputs = Array.from(document.querySelectorAll<HTMLInputElement>("input")).filter((input) => visible(input) && !codes.includes(input))
    const passwords = inputs.filter((input) => input.type === "password" && input.value)
    // One password: signing in. Twice the same: choosing one. Three: old, new, new again. Anything else is unclear.
    let field = passwords[0]
    if (passwords.length === 2 && passwords[0]!.value !== passwords[1]!.value) return
    if (passwords.length >= 3) field = passwords[1]
    if (!field) return
    const before = inputs.filter(
      (input) =>
        ["text", "email", "tel"].includes(input.type) &&
        input.form === field.form &&
        Boolean(input.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING)
    )
    const username = before[before.length - 1]?.value.trim() ?? ""
    const now = `${username}\n${field.value}`
    if (now === reported) return
    reported = now
    chrome.runtime.sendMessage({ type: "page-submitted", username, password: field.value }).then(
      // Most sites move on to another page, where the offer shows. One that stays put gets it here.
      (answer: { offer?: boolean } | undefined) => answer?.offer && window.setTimeout(() => void check(true), 1500),
      () => {}
    )
  }
  document.addEventListener("submit", capture, true)
  document.addEventListener("keydown", (event) => event.key === "Enter" && event.target instanceof HTMLInputElement && capture(), true)
  document.addEventListener(
    "click",
    (event) => {
      const provider = pressedProvider(event, hasFields(codeFields()))
      // Only a person's own press: not a page's, nor the one Even does when asked to.
      if (provider) return void (event.isTrusted ? pressed(provider) : (through = Date.now()))
      const button = event.target instanceof Element ? event.target.closest<HTMLElement>('button, input[type="submit"], [role="button"]') : null
      // Not the eye that shows a password, or other helpers inside a form.
      if (button && button.getAttribute("type") !== "button") capture()
    },
    true
  )

  window.addEventListener("blur", () => inGoogleFrame() && pressed("google"))

  let timer = 0
  const soon = () => {
    clearTimeout(timer)
    timer = window.setTimeout(() => void check(false), 400)
  }
  new MutationObserver(soon).observe(document.documentElement, { childList: true, subtree: true })
  // Back on this tab: the vault may have been opened or locked in the meantime.
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && void check(true))
  window.addEventListener("focus", () => void check(true))
  document.dispatchEvent(new CustomEvent("even-passkey-ready"))
  void check(true)
})()
