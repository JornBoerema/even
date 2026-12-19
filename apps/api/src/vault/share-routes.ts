import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"
import { getDb } from "@even/db"
import { openShareSchema, type OpenedShare } from "@even/vault-core/wire"
import { msg } from "../i18n"
import { overLimit } from "../lib/limit"
import { noStore, requireTrustedOrigin } from "../lib/session"
import { hashOf, parse, sameHash } from "./proof"

/**
 * Opening an item that was shared by a link (packages/vault-core/src/share.ts), by someone
 * without a vault or an account. The link's secret stays in their browser. What arrives is
 * a proof made from it, and what goes back is the sealed copy, which only the secret opens.
 *
 * It takes a POST with that proof, so an app that fetches links for a preview, or someone
 * who saw only the id in a log, doesn't use up a link that works once.
 */
export const shareRoutes = new Hono()

const MINUTE = 60_000

/** Links past their time go, whoever made them. */
export const forgetOldShares = () => getDb().vaultShare.deleteMany({ where: { expiresAt: { lt: new Date() } } })

shareRoutes.post("/:id/open", bodyLimit({ maxSize: 4 * 1024 }), requireTrustedOrigin, async (c) => {
  const id = z.uuid().safeParse(c.req.param("id"))
  const body = await parse(c, openShareSchema)
  if (!id.success || !body) return c.json({ error: msg(c, "invalidRequest") }, 400, noStore)
  const ip = (c.req.header("x-forwarded-for") ?? "").split(",")[0]?.trim() || c.req.header("x-real-ip") || "unknown"
  if (await overLimit(`vault-share-open:${ip}`, 60, 15 * MINUTE))
    return c.json({ error: msg(c, "vaultTooManyTries") }, 429, noStore)

  // One answer for stopped, expired, used up, never there and the wrong proof.
  const gone = () => c.json({ error: msg(c, "shareGone") }, 404, noStore)
  const db = getDb()
  const share = await db.vaultShare.findUnique({ where: { id: id.data } })
  if (!share || !sameHash(hashOf(body.authKey), share.authHash)) return gone()
  const now = new Date()
  // Counted in the same step as it is checked: of two who open it at once, one gets it.
  const { count } = await db.vaultShare.updateMany({
    where: { id: share.id, expiresAt: { gt: now }, ...(share.once ? { opens: 0 } : {}) },
    data: { opens: { increment: 1 }, openedAt: now, ...(share.once ? { data: "" } : {}) },
  })
  if (!count) return gone()
  const answer: OpenedShare = { data: share.data, once: share.once, expiresAt: share.expiresAt.toISOString() }
  return c.json(answer, 200, noStore)
})
