import "./instrument"
import * as Sentry from "@sentry/hono/node"
import { sentry } from "@sentry/hono/node"
import { waitUntil } from "@vercel/functions"
import { Hono } from "hono"
import { cors } from "hono/cors"
import { logger } from "hono/logger"
import { secureHeaders } from "hono/secure-headers"
import { getAuth } from "@even/auth/server"
import { env } from "./env"
import { accessRoutes, adminRoutes } from "./admin/routes"
import { mailRoutes } from "./mail/routes"
import { billingRoutes } from "./billing/routes"
import { connectionRoutes } from "./connections/routes"
import { onboardingRoutes } from "./onboarding/routes"
import { bookingLinkRoutes, bookingRoutes } from "./plan/booking-routes"
import { planRoutes } from "./plan/routes"
import { preferencesRoutes } from "./preferences/routes"
import { eviRoutes } from "./evi/routes"
import { searchRoutes } from "./search/routes"
import { statsRoutes } from "./stats/routes"
import { todoRoutes } from "./todo/routes"
import { vaultRoutes } from "./vault/routes"
import { shareRoutes } from "./vault/share-routes"
import { CLIENT_HEADER, requireCurrentClient } from "./lib/clients"
import { ORGANIZATION_HEADER } from "./lib/organization"

export const app = new Hono()

// First, so every route's errors and timings are seen.
app.use(sentry(app))
// A function is frozen once it answered: reports still on their way go out first.
app.use(async (_c, next) => {
  await next()
  waitUntil(Sentry.flush(2000))
})
app.use(logger())
app.use(secureHeaders({ crossOriginResourcePolicy: false }))
app.use(
  "/api/*",
  cors({
    origin: (origin) => (env.trustedOrigins.includes(origin) ? origin : null),
    credentials: true,
    allowHeaders: ["Content-Type", "Authorization", "Accept-Language", ORGANIZATION_HEADER, CLIENT_HEADER],
    allowMethods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    // The desktop app reads its session token from here after signing in.
    exposeHeaders: ["set-auth-token"],
    maxAge: 600,
  })
)
// After cors, so a browser can read the refusal.
app.use("/api/*", requireCurrentClient)

app.get("/health", (c) => c.json({ ok: true }))

// Better Auth: sessions and e-mail flows.
app.on(["GET", "POST"], "/api/auth/*", (c) => getAuth().handler(c.req.raw))

app.get("/api/config", (c) => c.json({ realtime: env.realtimeEnabled }))
app.route("/api/mail", mailRoutes)
app.route("/api/plan/links", bookingLinkRoutes)
app.route("/api/plan", planRoutes)
// Booking links, for whoever has one: no session.
app.route("/api/book", bookingRoutes)
app.route("/api/evi", eviRoutes)
app.route("/api/search", searchRoutes)
app.route("/api/billing", billingRoutes)
app.route("/api/connections", connectionRoutes)
app.route("/api/access", accessRoutes)
app.route("/api/onboarding", onboardingRoutes)
app.route("/api/preferences", preferencesRoutes)
app.route("/api/admin", adminRoutes)
app.route("/api/stats", statsRoutes)
app.route("/api/vault", vaultRoutes)
// An item shared by a link, for whoever has it: no session.
app.route("/api/share", shareRoutes)
app.route("/api", todoRoutes)
