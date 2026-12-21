import { dehydrate, focusManager, hydrate, QueryClient, type DehydratedState, type QueryKey } from "@tanstack/react-query"
import { QUERY_CACHE_PREFIX } from "@even/auth/client"

const HOUR = 60 * 60 * 1000

/**
 * The cache settings of every app in the Even shell. An app out of view sits in a
 * hidden <Activity>, where its queries have no listeners; with React Query's own
 * five minutes its data was dropped there, and coming back showed the skeleton
 * again. Kept for a day instead, so it shows at once and refreshes behind.
 */
export const APP_QUERY_DEFAULTS = {
  queries: { retry: 1, staleTime: 15_000, gcTime: 24 * HOUR },
} as const

export function createAppQueryClient() {
  watchAway()
  return new QueryClient({ defaultOptions: APP_QUERY_DEFAULTS })
}

/** Out of focus this long, Even counts as away: the timers stop asking the server. */
const AWAY_AFTER_MS = 2 * 60 * 1000
let watching = false

/**
 * React Query's timers (refetchInterval) only paused when the page was hidden.
 * The desktop app behind another window still counts as visible, so it asked the
 * server every minute all day, and the database never slept (Neon bills every
 * minute it is awake). Now Even is away once its window has been out of focus
 * for two minutes: the timers stop, and everything refreshes when it comes back.
 * Realtime signals and new-mail notifications keep coming meanwhile.
 */
function watchAway() {
  if (watching || typeof window === "undefined") return
  watching = true
  focusManager.setEventListener((setFocused) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let away = false
    const goAway = () => {
      clearTimeout(timer)
      if (away) return
      away = true
      setFocused(false)
    }
    // Only a return from away refreshes: switching windows for a moment does not.
    const back = () => {
      clearTimeout(timer)
      if (!away) return
      away = false
      setFocused(true)
    }
    const leave = () => {
      clearTimeout(timer)
      if (!away) timer = setTimeout(goAway, AWAY_AFTER_MS)
    }
    const visibility = () => {
      if (document.hidden) goAway()
      else if (document.hasFocus()) back()
      else leave()
    }
    window.addEventListener("focus", back)
    window.addEventListener("blur", leave)
    document.addEventListener("visibilitychange", visibility)
    if (!document.hasFocus()) leave()
    return () => {
      clearTimeout(timer)
      window.removeEventListener("focus", back)
      window.removeEventListener("blur", leave)
      document.removeEventListener("visibilitychange", visibility)
    }
  })
}

/** False while Even is away (see watchAway): for timers of an app's own. */
export const isPresent = () => focusManager.isFocused()

/** Calls `listener` when Even comes back or goes away; returns how to stop. */
export const onPresence = (listener: (present: boolean) => void) =>
  focusManager.subscribe((focused) => listener(focused))

/** What a cache kept on this device starts from; past this it is not shown. */
const KEPT_FOR = 7 * 24 * HOUR
/** Raised when what is kept no longer fits the apps reading it. */
const VERSION = 1
const SAVE_DELAY_MS = 1000

type Kept = { version: number; savedAt: number; state: DehydratedState }

const shared = new Map<string, QueryClient>()

/**
 * One cache that several apps share, so data they both read is fetched once (the
 * workspace: tasks and notes). With `keep`, the queries it picks are kept on this
 * device too: at the next start they show at once, and refresh behind. Signing
 * out forgets them (see QUERY_CACHE_PREFIX).
 */
export function sharedQueryClient(name: string, keep?: (key: QueryKey) => boolean) {
  const existing = shared.get(name)
  if (existing) return existing
  const client = createAppQueryClient()
  shared.set(name, client)
  if (keep && typeof window !== "undefined") keepOnDevice(client, `${QUERY_CACHE_PREFIX}${name}`, keep)
  return client
}

function keepOnDevice(client: QueryClient, storageKey: string, keep: (key: QueryKey) => boolean) {
  try {
    const raw = localStorage.getItem(storageKey)
    const kept = raw ? (JSON.parse(raw) as Kept) : null
    if (kept && kept.version === VERSION && Date.now() - kept.savedAt < KEPT_FOR) hydrate(client, kept.state)
    else if (raw) localStorage.removeItem(storageKey)
  } catch {
    // Unreadable: starts empty, and the next save replaces it.
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  const save = () => {
    timer = undefined
    try {
      const state = dehydrate(client, {
        shouldDehydrateQuery: (query) => query.state.status === "success" && keep(query.queryKey),
        shouldDehydrateMutation: () => false,
      })
      const kept: Kept = { version: VERSION, savedAt: Date.now(), state }
      localStorage.setItem(storageKey, JSON.stringify(kept))
    } catch {
      // Full or unavailable: the next start fetches, as before.
    }
  }
  client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" && event.type !== "removed") return
    if (event.type === "updated" && event.action.type !== "success") return
    if (!keep(event.query.queryKey)) return
    timer ??= setTimeout(save, SAVE_DELAY_MS)
  })
  // A window closing within the delay still keeps its last changes.
  window.addEventListener("pagehide", () => {
    if (timer === undefined) return
    clearTimeout(timer)
    save()
  })
}
