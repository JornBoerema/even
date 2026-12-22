import { useEffect, useRef, useState } from "react"
import { authHeaders } from "@even/auth/client"

const API_URL = (import.meta.env.VITE_API_URL ?? "http://localhost:4000").replace(/\/$/, "")

/** This device's copy, so the row is right from the first frame; the account's copy follows. */
const CACHE_KEY = "even.shell.unpinned"

function cached(known: (id: unknown) => boolean): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "[]")
    return Array.isArray(stored) ? stored.filter(known) : []
  } catch {
    return []
  }
}

function cache(ids: string[]) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(ids))
  } catch {
    // The account's copy comes in on the next start.
  }
}

function request(init?: RequestInit) {
  const headers = new Headers(authHeaders())
  headers.set("Content-Type", "application/json")
  return fetch(`${API_URL}/api/preferences`, {
    ...init,
    headers,
    credentials: "include",
    cache: "no-store",
  })
}

/**
 * The apps taken out of the sidebar's row, kept with the account so every device
 * shows the same row. Read again whenever the window comes back to the front.
 * `known` drops ids of apps this version does not have (yet), for the row only:
 * what is saved keeps them, so a newer device's choice survives an older one.
 * Without `enabled` nothing is read: no choice can be made or seen then.
 */
export function useUnpinnedApps<T extends string>(known: (id: unknown) => id is T, enabled: boolean) {
  const [saved, setSaved] = useState<string[]>(() => cached(() => true))
  // A choice made here wins over an answer that was already on its way.
  const changedAt = useRef(0)

  useEffect(() => {
    if (!enabled) return
    let stopped = false
    const load = () => {
      const asked = performance.now()
      request()
        .then(async (response) => {
          // Signed out, or an API from before this: this device's copy stays.
          if (!response.ok) return
          const data = (await response.json()) as { unpinnedApps?: unknown }
          if (stopped || asked < changedAt.current) return
          if (!Array.isArray(data.unpinnedApps)) return
          const ids = data.unpinnedApps.filter((id): id is string => typeof id === "string")
          setSaved(ids)
          cache(ids)
        })
        .catch((error: unknown) => console.warn("Loading the apps in the row failed", error))
    }
    load()
    const visible = () => {
      if (document.visibilityState === "visible") load()
    }
    document.addEventListener("visibilitychange", visible)
    window.addEventListener("focus", load)
    return () => {
      stopped = true
      document.removeEventListener("visibilitychange", visible)
      window.removeEventListener("focus", load)
    }
  }, [enabled])

  const set = (ids: string[]) => {
    changedAt.current = performance.now()
    setSaved(ids)
    cache(ids)
    request({ method: "PUT", body: JSON.stringify({ unpinnedApps: ids }) })
      .then((response) => {
        if (!response.ok) throw new Error(String(response.status))
      })
      .catch((error: unknown) => console.warn("Saving the apps in the row failed", error))
  }

  const unpinned = saved.filter(known)
  const pin = (app: T, keep: boolean) =>
    set(keep ? saved.filter((id) => id !== app) : [...new Set([...saved, app])])
  return { unpinned, pin }
}
