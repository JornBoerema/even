import { authHeaders } from "@even/auth/client"
import { currentLanguage } from "@even/i18n/react"

export const API_URL = (import.meta.env.VITE_API_URL ?? "http://localhost:4000").replace(/\/$/, "")

export class ApiError extends Error {
  status: number
  body: Record<string, unknown> | null
  constructor(message: string, status: number, body: Record<string, unknown> | null) {
    super(message)
    this.status = status
    this.body = body
  }
}

export const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * JSON request against the vault's routes. What goes out is sealed already: nothing
 * in a body here can be read by the API, a proxy or a log.
 */
export async function api<T>(path: string, init?: Omit<RequestInit, "body"> & { body?: unknown }): Promise<T> {
  const headers = new Headers(authHeaders())
  headers.set("Accept-Language", currentLanguage())
  if (init?.body !== undefined) headers.set("Content-Type", "application/json")
  const response = await fetch(`${API_URL}/api/vault${path}`, {
    cache: "no-store",
    ...init,
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    headers,
    credentials: "include",
  })
  const body = (await response.json().catch(() => null)) as ({ error?: string } & Record<string, unknown>) | null
  if (!response.ok) throw new ApiError(body?.error ?? response.statusText, response.status, body)
  return body as T
}
