import { API_URL, CLIENT } from "./config"

/**
 * The extension's own Even session: a token of its own, got through the account
 * site (see background.ts), kept in the extension's storage. It says who you are;
 * it does not open the vault. The site's cookies are never used or sent.
 */
export type Account = { id: string; email: string; name: string }
type Stored = { token?: string; account?: Account }

export async function readSession(): Promise<{ token: string; account: Account } | null> {
  const { token, account } = (await chrome.storage.local.get(["token", "account"])) as Stored
  return token && account ? { token, account } : null
}

export const writeSession = (token: string, account: Account) => chrome.storage.local.set({ token, account })

export async function clearSession() {
  await chrome.storage.local.remove(["token", "account", "hasVault"])
  await chrome.storage.session.clear()
}

export class ApiError extends Error {
  status: number
  body: Record<string, unknown> | null
  constructor(message: string, status: number, body: Record<string, unknown> | null) {
    super(message)
    this.status = status
    this.body = body
  }
}

/** JSON request against the Even API. Vault bodies are sealed before they get here. */
export async function api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const session = await readSession()
  const headers = new Headers({ "X-Even-Client": CLIENT, "Accept-Language": navigator.language })
  if (session) headers.set("Authorization", `Bearer ${session.token}`)
  if (init?.body !== undefined) headers.set("Content-Type", "application/json")
  const response = await fetch(`${API_URL}${path}`, {
    method: init?.method ?? "GET",
    headers,
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    cache: "no-store",
    credentials: "omit",
  })
  const body = (await response.json().catch(() => null)) as ({ error?: string } & Record<string, unknown>) | null
  // The session ended (signed out elsewhere, expired): start again at signing in.
  if (response.status === 401) await clearSession()
  if (!response.ok) throw new ApiError(body?.error ?? response.statusText, response.status, body)
  return body as T
}
