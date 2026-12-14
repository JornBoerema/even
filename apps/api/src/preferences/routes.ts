import { Hono } from "hono"
import { z } from "zod"
import { getDb } from "@even/db"
import { msg } from "../i18n"
import { noStore, requireSession, requireTrustedOrigin, type AppEnv } from "../lib/session"

/** What each person sets for Even itself, the same on every device: for now the apps in the sidebar's row. */
export const preferencesRoutes = new Hono<AppEnv>()

preferencesRoutes.get("/", requireSession, async (c) => {
  const user = await getDb().user.findUnique({
    where: { id: c.get("session").user.id },
    select: { unpinnedApps: true },
  })
  return c.json({ unpinnedApps: user?.unpinnedApps ?? [] }, 200, noStore)
})

// App ids, not checked against today's list: a newer client may know an app this API does not yet.
const body = z.object({
  unpinnedApps: z.array(z.string().regex(/^[a-z][a-z0-9-]{0,31}$/)).max(32),
})

preferencesRoutes.put("/", requireTrustedOrigin, requireSession, async (c) => {
  const parsed = body.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: msg(c, "invalidRequest") }, 400)
  const unpinnedApps = [...new Set(parsed.data.unpinnedApps)]
  await getDb().user.update({
    where: { id: c.get("session").user.id },
    data: { unpinnedApps },
  })
  return c.json({ unpinnedApps }, 200, noStore)
})
