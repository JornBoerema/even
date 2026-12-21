import { createMiddleware } from "hono/factory"
import { getAuth, type Session } from "@even/auth/server"
import { env } from "../env"
import { msg } from "../i18n"

export type AppEnv = { Variables: { session: Session } }

/** Requires a Better Auth session cookie (or bearer token for native apps). */
export const requireSession = createMiddleware<AppEnv>(async (c, next) => {
  const session = await getAuth().api.getSession({ headers: c.req.raw.headers })
  if (!session) return c.json({ error: msg(c, "signInAgain") }, 401)
  c.set("session", session)
  await next()
})

/** How long a session read for a realtime renewal is used again without asking the database. */
const REALTIME_SESSION_MS = 5 * 60 * 1000
const realtimeSessions = new Map<string, { session: Session; until: number }>()

/**
 * requireSession for the realtime routes only. Each open app renews its sealed
 * realtime query every minute (they last 60 s), and each renewal read the session
 * from the database: that alone kept Neon awake all day. Their answer only lets
 * the caller hear "something changed" on its own channel, so a session read in the
 * last five minutes will do. Kept per server instance, by the caller's credentials.
 */
export const requireRealtimeSession = createMiddleware<AppEnv>(async (c, next) => {
  const key = `${c.req.header("authorization") ?? ""}|${c.req.header("cookie") ?? ""}`
  const now = Date.now()
  const kept = realtimeSessions.get(key)
  if (kept && kept.until > now && new Date(kept.session.session.expiresAt).getTime() > now) {
    c.set("session", kept.session)
    return next()
  }
  const session = await getAuth().api.getSession({ headers: c.req.raw.headers })
  if (!session) {
    realtimeSessions.delete(key)
    return c.json({ error: msg(c, "signInAgain") }, 401)
  }
  if (realtimeSessions.size > 1000)
    for (const [old, entry] of realtimeSessions) if (entry.until <= now) realtimeSessions.delete(old)
  if (realtimeSessions.size > 1000) realtimeSessions.clear()
  realtimeSessions.set(key, { session, until: now + REALTIME_SESSION_MS })
  c.set("session", session)
  await next()
})

/** CSRF guard for cookie-authenticated writes: only known Even front-ends. */
export const requireTrustedOrigin = createMiddleware(async (c, next) => {
  const origin = c.req.header("origin")
  if (!origin || !env.trustedOrigins.includes(origin))
    return c.json({ error: msg(c, "invalidRequest") }, 403)
  await next()
})

export const noStore = { "Cache-Control": "private, no-store" }
