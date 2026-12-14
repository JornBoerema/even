import { hostOf, matchLogin, safeToFill } from "@even/vault-core/match"
import { parseTotp, totpCode } from "@even/vault-core/totp"
import { API_URL, APP_URL, CLIENT, CLIPBOARD_SECONDS } from "./lib/config"
import type { FillResult } from "./lib/fill"
import { writeSession, type Account } from "./lib/session"
import { lockIfIdle, openEntries, touch } from "./lib/vault"

/**
 * The extension's background. It signs in, locks an unused vault, clears the
 * clipboard after a copied secret, and is the one place that decides whether a
 * login may go into a page.
 *
 * Who may ask what:
 * - the extension's own pages (the popup, and Even's bar in its frame) may ask for
 *   the logins of a tab's site and ask to fill one in;
 * - the content script in a web page is not trusted with anything: it may ask
 *   whether there is something to show (yes or no), and it is handed one login
 *   only after a button in an extension page was pressed, and only if the browser
 *   itself says the page asking is on that login's site.
 */

/** What Even's bar shows of a login: never its password. */
export type PillItem = { id: string; title: string; username: string }

export type FillAnswer =
  | { ok: true; result: FillResult; codeCopied: boolean }
  | { ok: false; reason: "locked" | "other-site" | "not-secure" | "unreachable" }

/** From the extension's own pages. */
export type Message =
  | { type: "sign-in" }
  | { type: "clipboard-copied" }
  /** Fill a login in; `tabId` from the popup, the bar's own tab otherwise. */
  | { type: "fill"; itemId: string; tabId?: number; submit: boolean }
  | { type: "pill-items" }
  | { type: "pill-resize"; height: number }
  | { type: "pill-close"; dismiss: boolean }

/** From the content script in a page. */
type PageMessage = { type: "page-check" } | { type: "fill-request" }

/** What the content script gets back when it asks for the login it was told to expect. */
export type FillRequestAnswer =
  | { host: string; username: string; password: string; submit: boolean }
  | { failed: "locked" | "other-site" | "not-secure" }

function base64Url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")
}
const randomValue = (length: number) => base64Url(crypto.getRandomValues(new Uint8Array(length)))

/**
 * Signs in through the account site, as the desktop app does: the site, where you
 * are signed in already, asks you to confirm and hands back a one-time code. Only
 * this extension can redeem it (PKCE), for a session of its own.
 */
async function signIn() {
  const verifier = randomValue(48)
  const state = randomValue(24)
  const challenge = base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))))
  const url = new URL(`${APP_URL}/desktop`)
  url.search = new URLSearchParams({ extension: chrome.runtime.id, state, challenge }).toString()
  const answer = await chrome.identity.launchWebAuthFlow({ url: url.toString(), interactive: true })
  const params = new URL(answer ?? "").searchParams
  const code = params.get("code")
  if (!code || params.get("state") !== state) throw new Error("Sign-in was not completed")
  const response = await fetch(`${API_URL}/api/auth/desktop/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Even-Client": CLIENT },
    body: JSON.stringify({ code, verifier }),
    credentials: "omit",
  })
  const token = response.headers.get("set-auth-token")
  const body = (await response.json().catch(() => null)) as { user?: Account } | null
  if (!response.ok || !token || !body?.user) throw new Error("Sign-in failed")
  await chrome.storage.session.clear()
  await writeSession(token, body.user)
}

/** Puts text on the clipboard, or with nothing given takes what was copied off it. */
async function writeClipboard(text = "") {
  try {
    if (!(await chrome.offscreen.hasDocument()))
      await chrome.offscreen.createDocument({
        url: "offscreen.html",
        reasons: [chrome.offscreen.Reason.CLIPBOARD],
        justification: "Copies a two-factor code, and takes a copied password off the clipboard after half a minute.",
      })
    await chrome.runtime.sendMessage({ type: "offscreen-write-clipboard", text })
  } finally {
    await chrome.offscreen.closeDocument().catch(() => {})
  }
}

const clearClipboardLater = () => chrome.alarms.create("clear-clipboard", { when: Date.now() + CLIPBOARD_SECONDS * 1000 })

/** The logins of an open vault that belong to this page, the exact site first. */
async function loginsFor(url: string | undefined) {
  const entries = url && safeToFill(url) ? await openEntries() : null
  if (!entries || !url) return []
  return entries
    .flatMap((entry) => {
      const fit = entry.item?.type === "login" ? matchLogin(entry.item.urls, url) : null
      return fit && entry.item?.type === "login" ? [{ id: entry.id, item: entry.item, fit }] : []
    })
    .sort((a, b) => Number(b.fit === "exact") - Number(a.fit === "exact") || a.item.title.localeCompare(b.item.title))
}

/** A fill somebody pressed a button for, waiting for the page's content script to come and get it. */
const pending = new Map<number, { itemId: string; submit: boolean; until: number }>()

async function fill(tabId: number, itemId: string, submit: boolean): Promise<FillAnswer> {
  const entries = await openEntries()
  if (!entries) return { ok: false, reason: "locked" }
  const item = entries.find((entry) => entry.id === itemId)?.item
  if (item?.type !== "login") return { ok: false, reason: "unreachable" }
  pending.set(tabId, { itemId, submit, until: Date.now() + 5000 })
  const ask = () => chrome.tabs.sendMessage(tabId, { type: "even-fill" }, { frameId: 0 }) as Promise<FillResult | { failed: "locked" | "other-site" | "not-secure" } | undefined>
  try {
    let result = await ask().catch(() => undefined)
    if (!result) {
      // A page that was open before the extension was: bring the script in now. Only
      // works on the tab you opened the popup on; anywhere else it is refused.
      await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] })
      result = await ask()
    }
    if (!result) return { ok: false, reason: "unreachable" }
    if ("failed" in result) return { ok: false, reason: result.failed }
    let codeCopied = false
    const totp = "refused" in result || !result.password ? null : parseTotp(item.totp)
    if (totp) {
      // The code for the next step, ready to paste.
      await writeClipboard(totpCode(totp).code)
      void clearClipboardLater()
      codeCopied = true
    }
    void touch()
    return { ok: true, result, codeCopied }
  } catch {
    return { ok: false, reason: "unreachable" }
  } finally {
    pending.delete(tabId)
  }
}

/**
 * The content script comes for the login it was told to expect. `url` is what the
 * browser says the asking page is, not what the page says about itself.
 */
async function handOver(tabId: number, url: string): Promise<FillRequestAnswer> {
  const waiting = pending.get(tabId)
  pending.delete(tabId)
  const entries = waiting && waiting.until > Date.now() ? await openEntries() : null
  const item = entries?.find((entry) => entry.id === waiting!.itemId)?.item
  const host = hostOf(url)
  if (!waiting || item?.type !== "login" || !host) return { failed: "locked" }
  if (!matchLogin(item.urls, url)) return { failed: "other-site" }
  if (!safeToFill(url)) return { failed: "not-secure" }
  return { host, username: item.username, password: item.password, submit: waiting.submit }
}

const OWN = chrome.runtime.getURL("")
const toPage = (tabId: number, message: unknown) => chrome.tabs.sendMessage(tabId, message, { frameId: 0 }).catch(() => {})

chrome.runtime.onMessage.addListener((message: Message | PageMessage, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return
  const answer = (work: Promise<unknown>) => {
    work.then(respond, () => respond(undefined))
    return true
  }
  const tabId = sender.tab?.id

  // A web page's content script: the two questions it may ask, and nothing else.
  if (!sender.url?.startsWith(OWN)) {
    if (tabId === undefined || sender.frameId !== 0 || !sender.url) return
    const url = sender.url
    if (message.type === "page-check") return answer(loginsFor(url).then((logins) => ({ show: logins.length > 0 })))
    if (message.type === "fill-request") return answer(handOver(tabId, url))
    return
  }

  // The extension's own pages.
  if (message.type === "sign-in")
    return answer(
      signIn().then(
        () => ({ ok: true }),
        (error: unknown) => ({ ok: false, error: String(error) })
      )
    )
  if (message.type === "clipboard-copied") return void clearClipboardLater()
  if (message.type === "fill") {
    const target = message.tabId ?? tabId
    if (target === undefined) return
    return answer(fill(target, message.itemId, message.submit))
  }
  if (tabId === undefined) return
  if (message.type === "pill-items")
    return answer(
      loginsFor(sender.tab?.url).then((logins) => ({
        items: logins.map(({ id, item }): PillItem => ({ id, title: item.title, username: item.username })),
      }))
    )
  if (message.type === "pill-resize") return void toPage(tabId, { type: "even-pill-size", height: Math.min(Math.max(Number(message.height) || 0, 0), 420) })
  if (message.type === "pill-close") return void toPage(tabId, { type: "even-pill-close", dismiss: message.dismiss === true })
})

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "auto-lock") void lockIfIdle()
  if (alarm.name === "clear-clipboard") void writeClipboard()
})

const watchIdle = () => chrome.alarms.create("auto-lock", { periodInMinutes: 1 })
chrome.runtime.onInstalled.addListener(watchIdle)
chrome.runtime.onStartup.addListener(watchIdle)
