import { API_URL, APP_URL, CLIENT, CLIPBOARD_SECONDS } from "./lib/config"
import { writeSession, type Account } from "./lib/session"
import { lockIfIdle } from "./lib/vault"

/**
 * The extension's background. It holds no keys and no items of its own: it signs
 * in, locks an unused vault, and clears the clipboard after a copied secret.
 */

export type Message = { type: "sign-in" } | { type: "clipboard-copied" }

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

async function clearClipboard() {
  try {
    if (!(await chrome.offscreen.hasDocument()))
      await chrome.offscreen.createDocument({
        url: "offscreen.html",
        reasons: [chrome.offscreen.Reason.CLIPBOARD],
        justification: "Takes a copied password off the clipboard after half a minute.",
      })
    await chrome.runtime.sendMessage({ type: "offscreen-clear-clipboard" })
  } finally {
    await chrome.offscreen.closeDocument().catch(() => {})
  }
}

chrome.runtime.onMessage.addListener((message: Message, sender, respond) => {
  // Only the extension's own pages are listened to.
  if (sender.id !== chrome.runtime.id) return
  if (message.type === "sign-in") {
    signIn().then(
      () => respond({ ok: true }),
      (error: unknown) => respond({ ok: false, error: String(error) })
    )
    return true
  }
  if (message.type === "clipboard-copied")
    void chrome.alarms.create("clear-clipboard", { when: Date.now() + CLIPBOARD_SECONDS * 1000 })
})

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "auto-lock") void lockIfIdle()
  if (alarm.name === "clear-clipboard") void clearClipboard()
})

const watchIdle = () => chrome.alarms.create("auto-lock", { periodInMinutes: 1 })
chrome.runtime.onInstalled.addListener(watchIdle)
chrome.runtime.onStartup.addListener(watchIdle)
