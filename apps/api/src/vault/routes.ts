import { createHash, randomUUID, timingSafeEqual } from "node:crypto"
import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { createMiddleware } from "hono/factory"
import { z } from "zod"
import { getDb } from "@even/db"
import {
  changePasswordSchema,
  MAX_ITEMS,
  renewRecoverySchema,
  saveItemSchema,
  setupSchema,
  shareUnlockSchema,
  sharedUnlockSchema,
  unlockSchema,
  type AccountState,
  type SealedItem,
  type Unlocked,
} from "@even/vault-core/wire"
import { msg } from "../i18n"
import { overLimit } from "../lib/limit"
import { noStore, requireSession, requireTrustedOrigin, type AppEnv } from "../lib/session"

/**
 * Even inloggen. The API is a locked cupboard for sealed values: it can't open
 * anything it keeps (see packages/vault-core). What it does guard:
 *
 * - sealed data only leaves for a session that proved the master password
 *   (vault_unlock), so a stolen session has nothing to guess passwords against;
 * - proving it is rate-limited per person;
 * - a lock (master password, recovery key) only changes with proof of one of them.
 *
 * Nothing here may log a request body, and no error may carry one.
 */
export const vaultRoutes = new Hono<AppEnv>()

const UNLOCK_HOURS = 12
const BIN_DAYS = 30
const MINUTE = 60_000

vaultRoutes.use("*", bodyLimit({ maxSize: 512 * 1024 }))
vaultRoutes.use("*", requireSession)
vaultRoutes.use("*", async (c, next) => {
  if (c.req.method !== "GET") return requireTrustedOrigin(c, next)
  await next()
})

/** The auth key is random-looking and long, so one plain hash keeps it safe at rest. */
const hashOf = (authKey: string) => createHash("sha256").update(Buffer.from(authKey, "base64")).digest("hex")

function sameHash(a: string, b: string) {
  const left = Buffer.from(a, "hex")
  const right = Buffer.from(b, "hex")
  return left.length === right.length && timingSafeEqual(left, right)
}

const userOf = (c: { get: (key: "session") => AppEnv["Variables"]["session"] }) => c.get("session").user.id
const sessionOf = (c: { get: (key: "session") => AppEnv["Variables"]["session"] }) => c.get("session").session.id

async function isUnlocked(sessionId: string) {
  const grant = await getDb().vaultUnlock.findUnique({ where: { sessionId } })
  return !!grant && grant.expiresAt > new Date()
}

function grantUnlock(sessionId: string) {
  const expiresAt = new Date(Date.now() + UNLOCK_HOURS * 60 * MINUTE)
  return getDb().vaultUnlock.upsert({
    where: { sessionId },
    create: { sessionId, expiresAt },
    update: { expiresAt },
  })
}

/** Sealed data only for a session that proved the master password. */
const requireUnlocked = createMiddleware<AppEnv>(async (c, next) => {
  if (!(await isUnlocked(sessionOf(c)))) return c.json({ error: msg(c, "vaultLocked"), locked: true }, 423, noStore)
  await next()
})

async function parse<T extends z.ZodType>(c: { req: { json: () => Promise<unknown> } }, schema: T) {
  const parsed = schema.safeParse(await c.req.json().catch(() => null))
  return parsed.success ? (parsed.data as z.infer<T>) : null
}

async function unlockedAnswer(userId: string, wrappedAccountKey: string): Promise<Unlocked> {
  const db = getDb()
  const [account, members] = await Promise.all([
    db.vaultAccount.findUniqueOrThrow({ where: { userId } }),
    db.vaultMember.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
  ])
  return {
    wrappedAccountKey,
    wrappedRecoveryKey: account.wrappedRecoveryKey,
    publicKey: account.publicKey,
    wrappedPrivateKey: account.wrappedPrivateKey,
    vaults: members.map((member) => ({ id: member.vaultId, wrappedKey: member.wrappedKey, keyKind: member.keyKind })),
  }
}

// Whether this person has a vault, and how their master key is derived (not a secret:
// the device needs it before it can prove anything).
vaultRoutes.get("/account", async (c) => {
  const account = await getDb().vaultAccount.findUnique({
    where: { userId: userOf(c) },
    select: { kdf: true },
  })
  const state: AccountState = account
    ? { exists: true, unlocked: await isUnlocked(sessionOf(c)), kdf: account.kdf as never }
    : { exists: false }
  return c.json(state, 200, noStore)
})

// Setting a vault up: once per person.
vaultRoutes.post("/account", async (c) => {
  const body = await parse(c, setupSchema)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  const userId = userOf(c)
  const db = getDb()
  try {
    await db.$transaction([
      db.vaultAccount.create({
        data: {
          userId,
          kdf: body.password.kdf,
          authHash: hashOf(body.password.authKey),
          wrappedAccountKey: body.password.wrappedAccountKey,
          recoveryAuthHash: hashOf(body.recovery.authKey),
          recoveryWrappedAccountKey: body.recovery.wrappedAccountKey,
          wrappedRecoveryKey: body.recovery.wrappedRecoveryKey,
          publicKey: body.publicKey,
          wrappedPrivateKey: body.wrappedPrivateKey,
        },
      }),
      db.vault.create({
        data: { id: body.vault.id, members: { create: { userId, wrappedKey: body.vault.wrappedKey } } },
      }),
    ])
  } catch {
    return c.json({ error: msg(c, "vaultExists") }, 409)
  }
  await grantUnlock(sessionOf(c))
  return c.json(await unlockedAnswer(userId, body.password.wrappedAccountKey), 201, noStore)
})

// Proving the master password. Ten tries per quarter of an hour, on top of the slow
// derivation every try costs on the device.
vaultRoutes.post("/unlock", async (c) => {
  const body = await parse(c, unlockSchema)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  const userId = userOf(c)
  if (await overLimit(`vault-unlock:${userId}`, 10, 15 * MINUTE))
    return c.json({ error: msg(c, "vaultTooManyTries") }, 429, noStore)
  const account = await getDb().vaultAccount.findUnique({ where: { userId } })
  if (!account) return c.json({ error: msg(c, "vaultMissing") }, 404)
  if (!sameHash(hashOf(body.authKey), account.authHash))
    return c.json({ error: msg(c, "vaultWrongPassword") }, 403, noStore)
  await grantUnlock(sessionOf(c))
  return c.json(await unlockedAnswer(userId, account.wrappedAccountKey), 200, noStore)
})

// The same with the recovery key, which is far too long to guess; five tries an hour.
vaultRoutes.post("/recover", async (c) => {
  const body = await parse(c, unlockSchema)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  const userId = userOf(c)
  if (await overLimit(`vault-recover:${userId}`, 5, 60 * MINUTE))
    return c.json({ error: msg(c, "vaultTooManyTries") }, 429, noStore)
  const account = await getDb().vaultAccount.findUnique({ where: { userId } })
  if (!account) return c.json({ error: msg(c, "vaultMissing") }, 404)
  if (!sameHash(hashOf(body.authKey), account.recoveryAuthHash))
    return c.json({ error: msg(c, "vaultWrongRecoveryKey") }, 403, noStore)
  await grantUnlock(sessionOf(c))
  return c.json(await unlockedAnswer(userId, account.recoveryWrappedAccountKey), 200, noStore)
})

// An open vault passed on to the browser extension on the same computer (vault-core
// bridge.ts). The session that proved the master password registers the hash of a
// one-time token the extension made up; the extension redeems the token for its own
// session. Same person only, once, within a minute. What this adds for a thief: with
// a stolen session that is already unlocked they could unlock a second stolen one,
// and the first already reads everything sealed.
const SHARE_SECONDS = 60
const shareId = (grantHex: string) => `vault-share:${grantHex}`

vaultRoutes.post("/unlock/share", requireUnlocked, async (c) => {
  const body = await parse(c, shareUnlockSchema)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  const userId = userOf(c)
  if (await overLimit(`vault-share:${userId}`, 60, 15 * MINUTE))
    return c.json({ error: msg(c, "vaultTooManyTries") }, 429, noStore)
  const db = getDb()
  await db.verification.deleteMany({ where: { identifier: { startsWith: "vault-share:" }, expiresAt: { lt: new Date() } } })
  await db.verification.create({
    data: {
      id: randomUUID(),
      identifier: shareId(Buffer.from(body.grant, "base64").toString("hex")),
      value: userId,
      expiresAt: new Date(Date.now() + SHARE_SECONDS * 1000),
    },
  })
  return c.json({ ok: true }, 200, noStore)
})

vaultRoutes.post("/unlock/shared", async (c) => {
  const body = await parse(c, sharedUnlockSchema)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  const userId = userOf(c)
  if (await overLimit(`vault-shared:${userId}`, 60, 15 * MINUTE))
    return c.json({ error: msg(c, "vaultTooManyTries") }, 429, noStore)
  const db = getDb()
  // Taken away on the first try, right or wrong: a token is never tried twice.
  const identifier = shareId(hashOf(body.token))
  const found = await db.verification.findFirst({ where: { identifier } })
  if (found) await db.verification.deleteMany({ where: { identifier } })
  if (!found || found.expiresAt < new Date() || found.value !== userId)
    return c.json({ error: msg(c, "vaultLocked"), locked: true }, 423, noStore)
  await grantUnlock(sessionOf(c))
  return c.json({ ok: true }, 200, noStore)
})

vaultRoutes.post("/lock", async (c) => {
  await getDb().vaultUnlock.deleteMany({ where: { sessionId: sessionOf(c) } })
  return c.json({ ok: true }, 200, noStore)
})

/** A lock changes only for someone who proves the master password or the recovery key, again. */
async function proven(userId: string, proof: { by: "password" | "recovery"; authKey: string }) {
  if (await overLimit(`vault-proof:${userId}`, 10, 15 * MINUTE)) return "limit" as const
  const account = await getDb().vaultAccount.findUnique({ where: { userId } })
  if (!account) return "wrong" as const
  const expected = proof.by === "password" ? account.authHash : account.recoveryAuthHash
  return sameHash(hashOf(proof.authKey), expected) ? ("ok" as const) : ("wrong" as const)
}

// A new master password. Every other device has to prove the new one.
vaultRoutes.put("/password", requireUnlocked, async (c) => {
  const body = await parse(c, changePasswordSchema)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  const userId = userOf(c)
  const proof = await proven(userId, body.proof)
  if (proof === "limit") return c.json({ error: msg(c, "vaultTooManyTries") }, 429, noStore)
  if (proof === "wrong") return c.json({ error: msg(c, "vaultWrongPassword") }, 403, noStore)
  const db = getDb()
  await db.$transaction([
    db.vaultAccount.update({
      where: { userId },
      data: {
        kdf: body.password.kdf,
        authHash: hashOf(body.password.authKey),
        wrappedAccountKey: body.password.wrappedAccountKey,
      },
    }),
    db.vaultUnlock.deleteMany({ where: { session: { userId }, sessionId: { not: sessionOf(c) } } }),
  ])
  return c.json({ ok: true }, 200, noStore)
})

// A new recovery key; the old one stops working here.
vaultRoutes.put("/recovery", requireUnlocked, async (c) => {
  const body = await parse(c, renewRecoverySchema)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  const userId = userOf(c)
  const proof = await proven(userId, body.proof)
  if (proof === "limit") return c.json({ error: msg(c, "vaultTooManyTries") }, 429, noStore)
  if (proof === "wrong") return c.json({ error: msg(c, "vaultWrongPassword") }, 403, noStore)
  await getDb().vaultAccount.update({
    where: { userId },
    data: {
      recoveryAuthHash: hashOf(body.recovery.authKey),
      recoveryWrappedAccountKey: body.recovery.wrappedAccountKey,
      wrappedRecoveryKey: body.recovery.wrappedRecoveryKey,
    },
  })
  return c.json({ ok: true }, 200, noStore)
})

type ItemRow = {
  id: string
  vaultId: string
  revision: number
  data: string
  createdAt: Date
  updatedAt: Date
  deletedAt: Date | null
}

const wireItem = (item: ItemRow): SealedItem => ({
  id: item.id,
  vaultId: item.vaultId,
  revision: item.revision,
  data: item.data,
  createdAt: item.createdAt.toISOString(),
  updatedAt: item.updatedAt.toISOString(),
  deletedAt: item.deletedAt?.toISOString() ?? null,
})

/** Items in the vaults this person may open. */
const mine = (userId: string) => ({ vault: { members: { some: { userId } } } })

vaultRoutes.get("/items", requireUnlocked, async (c) => {
  const db = getDb()
  const userId = userOf(c)
  // The bin empties itself: what lay there for a month goes for good.
  await db.vaultItem.deleteMany({
    where: { ...mine(userId), deletedAt: { lt: new Date(Date.now() - BIN_DAYS * 24 * 60 * MINUTE) } },
  })
  const items = await db.vaultItem.findMany({ where: mine(userId), orderBy: { createdAt: "asc" } })
  return c.json({ items: items.map(wireItem) }, 200, noStore)
})

const itemId = z.uuid()

// Saves an item: new at revision 1, else exactly one revision on from what the API has.
// A device that worked from an older copy gets the newer one back and decides itself.
vaultRoutes.put("/items/:id", requireUnlocked, async (c) => {
  const id = itemId.safeParse(c.req.param("id"))
  const body = await parse(c, saveItemSchema)
  if (!id.success || !body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  const db = getDb()
  const userId = userOf(c)
  const member = await db.vaultMember.findUnique({ where: { vaultId_userId: { vaultId: body.vaultId, userId } } })
  if (!member) return c.json({ error: msg(c, "vaultMissing") }, 404)

  if (body.revision === 1) {
    if ((await db.vaultItem.count({ where: { vaultId: body.vaultId } })) >= MAX_ITEMS)
      return c.json({ error: msg(c, "vaultFull") }, 409)
    try {
      const item = await db.vaultItem.create({
        data: { id: id.data, vaultId: body.vaultId, revision: 1, data: body.data },
      })
      return c.json({ item: wireItem(item) }, 201, noStore)
    } catch {
      return c.json({ error: msg(c, "vaultConflict") }, 409, noStore)
    }
  }

  const changed = await db.vaultItem.updateMany({
    where: { id: id.data, vaultId: body.vaultId, revision: body.revision - 1 },
    data: { revision: body.revision, data: body.data },
  })
  const item = await db.vaultItem.findFirst({ where: { id: id.data, vaultId: body.vaultId } })
  if (!item) return c.json({ error: msg(c, "vaultMissing") }, 404)
  if (changed.count === 0) return c.json({ error: msg(c, "vaultConflict"), item: wireItem(item) }, 409, noStore)
  return c.json({ item: wireItem(item) }, 200, noStore)
})

async function setDeleted(userId: string, id: string, deletedAt: Date | null) {
  const changed = await getDb().vaultItem.updateMany({ where: { id, ...mine(userId) }, data: { deletedAt } })
  return changed.count > 0
}

vaultRoutes.post("/items/:id/trash", requireUnlocked, async (c) => {
  const id = itemId.safeParse(c.req.param("id"))
  if (!id.success) return c.json({ error: msg(c, "invalidRequest") }, 400)
  if (!(await setDeleted(userOf(c), id.data, new Date()))) return c.json({ error: msg(c, "vaultMissing") }, 404)
  return c.json({ ok: true }, 200, noStore)
})

vaultRoutes.post("/items/:id/restore", requireUnlocked, async (c) => {
  const id = itemId.safeParse(c.req.param("id"))
  if (!id.success) return c.json({ error: msg(c, "invalidRequest") }, 400)
  if (!(await setDeleted(userOf(c), id.data, null))) return c.json({ error: msg(c, "vaultMissing") }, 404)
  return c.json({ ok: true }, 200, noStore)
})

// For good: only from the bin.
vaultRoutes.delete("/items/:id", requireUnlocked, async (c) => {
  const id = itemId.safeParse(c.req.param("id"))
  if (!id.success) return c.json({ error: msg(c, "invalidRequest") }, 400)
  const gone = await getDb().vaultItem.deleteMany({
    where: { id: id.data, ...mine(userOf(c)), deletedAt: { not: null } },
  })
  if (gone.count === 0) return c.json({ error: msg(c, "vaultMissing") }, 404)
  return c.json({ ok: true }, 200, noStore)
})
