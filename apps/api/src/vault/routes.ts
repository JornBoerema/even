import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto"
import { Hono, type Context } from "hono"
import { bodyLimit } from "hono/body-limit"
import { createMiddleware } from "hono/factory"
import { z } from "zod"
import { getAuth } from "@even/auth/server"
import { getDb } from "@even/db"
import {
  changePasswordSchema,
  createShareSchema,
  KDF_DEFAULTS,
  MAX_ITEMS,
  renewRecoverySchema,
  saveItemSchema,
  setupSchema,
  shareUnlockSchema,
  sharedUnlockSchema,
  signInSchema,
  signInStartSchema,
  unlockSchema,
  type AccountState,
  type SealedItem,
  type SharedLink,
  type SignedIn,
  type SignInStart,
  type Unlocked,
} from "@even/vault-core/wire"
import { msg } from "../i18n"
import { overLimit } from "../lib/limit"
import { noStore, requireTrustedOrigin } from "../lib/session"
import { hashOf, parse, sameHash } from "./proof"
import { forgetOldShares } from "./share-routes"

/**
 * Even inloggen. The API is a locked cupboard for sealed values: it can't open
 * anything it keeps (see packages/vault-core). What it does guard:
 *
 * - sealed data only leaves for a device that proved the master password, so a stolen
 *   session or token has nothing to guess passwords against;
 * - proving it is rate-limited;
 * - a lock (master password, recovery key) only changes with proof of one of them.
 *
 * A vault has one of two doors:
 *
 * - its own lock (kdf.v = 2): the e-mail address says whose vault, and the auth key
 *   proves the master password and the secret key together. No Even session comes into
 *   it, so the vault can hold the Even account's own password and second step. A device
 *   that signed in gets a vault session (vault_session) and its token;
 * - the Even session: vaults from before the lock of their own, as the web app and the
 *   browser extension open them.
 *
 * A vault moves from the second door to the first when its password lock gets a secret
 * key (PUT /password, or POST /account for a new one). The way back is closed, and from
 * then on an Even session opens nothing of it.
 *
 * Nothing here may log a request body, and no error may carry one.
 */

/** Who is asking: through which door, and which of their devices. */
type Actor = { userId: string; sessionId: string; door: "own" | "even"; unlockedUntil?: Date | null }
type VaultEnv = { Variables: { actor: Actor } }

export const vaultRoutes = new Hono<VaultEnv>()

const UNLOCK_HOURS = 12
const BIN_DAYS = 30
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
/** A device that didn't open its vault for this long signs in again: its secret key and the master password. */
const SESSION_IDLE_DAYS = 90

vaultRoutes.use("*", bodyLimit({ maxSize: 512 * 1024 }))
vaultRoutes.use("*", async (c, next) => {
  if (c.req.method !== "GET") return requireTrustedOrigin(c, next)
  await next()
})

const NO_HASH = "0".repeat(64)

/** A vault session's token: 32 random bytes, so a plain hash keeps it safe at rest too. */
const TOKEN = /^Bearer (evv_[A-Za-z0-9_-]{43})$/
const newToken = () => `evv_${randomBytes(32).toString("base64url")}`
const tokenHashOf = (token: string) => createHash("sha256").update(token).digest("hex")

const hasOwnLock = (kdf: unknown) => (kdf as { v?: unknown } | null)?.v === 2
const unlockEnd = () => new Date(Date.now() + UNLOCK_HOURS * 60 * MINUTE)

async function unlockedAnswer(userId: string, wrappedAccountKey: string): Promise<Unlocked> {
  const db = getDb()
  const [account, members] = await Promise.all([
    db.vaultAccount.findUniqueOrThrow({ where: { userId } }),
    db.vaultMember.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
  ])
  return {
    wrappedAccountKey,
    wrappedRecoveryKey: account.wrappedRecoveryKey,
    ...(account.wrappedSecretKey ? { wrappedSecretKey: account.wrappedSecretKey } : {}),
    publicKey: account.publicKey,
    wrappedPrivateKey: account.wrappedPrivateKey,
    vaults: members.map((member) => ({ id: member.vaultId, wrappedKey: member.wrappedKey, keyKind: member.keyKind })),
  }
}

// ─── The vault's own lock: signing in without an Even session ───────────────

const ipOf = (c: Context) =>
  (c.req.header("x-forwarded-for") ?? "").split(",")[0]?.trim() || c.req.header("x-real-ip") || "unknown"

/** The vault of this e-mail address, if it has its own lock. */
async function ownLockOf(email: string) {
  const user = await getDb().user.findFirst({
    where: { email: { equals: email, mode: "insensitive" } },
    select: { id: true, email: true, vaultAccount: true },
  })
  if (!user?.vaultAccount || !hasOwnLock(user.vaultAccount.kdf)) return null
  return { user: { id: user.id, email: user.email }, account: user.vaultAccount }
}

/**
 * What an address without such a vault gets: the same every time and shaped like a
 * real answer, so asking tells nobody who has a vault here.
 */
function madeUpKdf(email: string): SignInStart["kdf"] {
  const salt = createHmac("sha256", process.env.BETTER_AUTH_SECRET ?? "")
    .update(`vault-sign-in-salt:${email}`)
    .digest()
    .subarray(0, 16)
    .toString("base64")
  return { ...KDF_DEFAULTS, salt, v: 2 }
}

/** A vault session for a device that just proved a lock: unlocked from the start. */
async function newSession(userId: string) {
  const db = getDb()
  const token = newToken()
  await db.vaultSession.deleteMany({
    where: { userId, lastUsedAt: { lt: new Date(Date.now() - SESSION_IDLE_DAYS * DAY) } },
  })
  await db.vaultSession.create({
    data: { id: randomUUID(), userId, tokenHash: tokenHashOf(token), unlockedUntil: unlockEnd() },
  })
  return token
}

// How the master key of this address's vault is derived (not a secret: the device needs
// it before it can prove anything).
vaultRoutes.post("/sign-in/start", async (c) => {
  const body = await parse(c, signInStartSchema)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  if (await overLimit(`vault-sign-in-start:${ipOf(c)}`, 60, 15 * MINUTE))
    return c.json({ error: msg(c, "vaultTooManyTries") }, 429, noStore)
  const found = await ownLockOf(body.email)
  const answer: SignInStart = { kdf: found ? (found.account.kdf as never) : madeUpKdf(body.email) }
  return c.json(answer, 200, noStore)
})

// Proving the master password and the secret key, on a device that has no vault session
// (yet, or any more). Ten tries per quarter of an hour per address; the auth key can't
// be made without the secret key, which is far too long to guess. Someone who burns the
// tries of an address they don't own only keeps new devices out for a while: a device
// that signed in before proves its master password at /unlock, with its own count.
vaultRoutes.post("/sign-in", async (c) => {
  const body = await parse(c, signInSchema)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  if (await overLimit(`vault-sign-in:${body.email}`, 10, 15 * MINUTE))
    return c.json({ error: msg(c, "vaultTooManyTries") }, 429, noStore)
  const found = await ownLockOf(body.email)
  // One answer, and the same work, whether the address, the secret key or the master password was wrong.
  const right = sameHash(hashOf(body.authKey), found?.account.authHash ?? NO_HASH)
  if (!found || !right) return c.json({ error: msg(c, "vaultWrongSignIn") }, 403, noStore)
  const answer: SignedIn = {
    token: await newSession(found.user.id),
    user: found.user,
    ...(await unlockedAnswer(found.user.id, found.account.wrappedAccountKey)),
  }
  return c.json(answer, 200, noStore)
})

// The same with the recovery key, for who forgot the master password or lost the secret
// key; five tries an hour per address.
vaultRoutes.post("/sign-in/recover", async (c) => {
  const body = await parse(c, signInSchema)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  if (await overLimit(`vault-sign-in-recover:${body.email}`, 5, 60 * MINUTE))
    return c.json({ error: msg(c, "vaultTooManyTries") }, 429, noStore)
  const found = await ownLockOf(body.email)
  const right = sameHash(hashOf(body.authKey), found?.account.recoveryAuthHash ?? NO_HASH)
  if (!found || !right) return c.json({ error: msg(c, "vaultWrongRecoverySignIn") }, 403, noStore)
  const answer: SignedIn = {
    token: await newSession(found.user.id),
    user: found.user,
    ...(await unlockedAnswer(found.user.id, found.account.recoveryWrappedAccountKey)),
  }
  return c.json(answer, 200, noStore)
})

// ─── Everything below is for a device that is known: by its vault session, or by an Even session ───

vaultRoutes.use("*", async (c, next) => {
  const token = c.req.header("authorization")?.match(TOKEN)?.[1]
  if (token) {
    const db = getDb()
    const session = await db.vaultSession.findUnique({ where: { tokenHash: tokenHashOf(token) } })
    const now = Date.now()
    if (!session || session.lastUsedAt.getTime() < now - SESSION_IDLE_DAYS * DAY) {
      if (session) await db.vaultSession.deleteMany({ where: { id: session.id } })
      return c.json({ error: msg(c, "signInAgain") }, 401)
    }
    if (session.lastUsedAt.getTime() < now - DAY)
      await db.vaultSession.updateMany({ where: { id: session.id }, data: { lastUsedAt: new Date(now) } })
    c.set("actor", {
      userId: session.userId,
      sessionId: session.id,
      door: "own",
      unlockedUntil: session.unlockedUntil,
    })
    return next()
  }
  const session = await getAuth().api.getSession({ headers: c.req.raw.headers })
  if (!session) return c.json({ error: msg(c, "signInAgain") }, 401)
  c.set("actor", { userId: session.user.id, sessionId: session.session.id, door: "even" })
  await next()
})

async function isUnlocked(actor: Actor) {
  if (actor.door === "own") return !!actor.unlockedUntil && actor.unlockedUntil > new Date()
  const grant = await getDb().vaultUnlock.findUnique({ where: { sessionId: actor.sessionId } })
  return !!grant && grant.expiresAt > new Date()
}

async function grantUnlock(actor: Actor) {
  const expiresAt = unlockEnd()
  if (actor.door === "own") {
    await getDb().vaultSession.updateMany({ where: { id: actor.sessionId }, data: { unlockedUntil: expiresAt } })
    return
  }
  await getDb().vaultUnlock.upsert({
    where: { sessionId: actor.sessionId },
    create: { sessionId: actor.sessionId, expiresAt },
    update: { expiresAt },
  })
}

/** Sealed data only for a device that proved the master password. */
const requireUnlocked = createMiddleware<VaultEnv>(async (c, next) => {
  if (!(await isUnlocked(c.get("actor")))) return c.json({ error: msg(c, "vaultLocked"), locked: true }, 423, noStore)
  await next()
})

// Whether this person has a vault, and how their master key is derived (not a secret:
// the device needs it before it can prove anything).
vaultRoutes.get("/account", async (c) => {
  const actor = c.get("actor")
  const account = await getDb().vaultAccount.findUnique({
    where: { userId: actor.userId },
    select: { kdf: true },
  })
  const state: AccountState = account
    ? { exists: true, unlocked: await isUnlocked(actor), kdf: account.kdf as never }
    : { exists: false }
  return c.json(state, 200, noStore)
})

// Setting a vault up: once per person, and by who is signed in to Even, which says
// whose vault it becomes. With a secret key in its lock the vault has its own lock from
// the start: the device signs in to that next, and this Even session opens nothing.
vaultRoutes.post("/account", async (c) => {
  const body = await parse(c, setupSchema)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  const actor = c.get("actor")
  if (actor.door !== "even") return c.json({ error: msg(c, "vaultExists") }, 409)
  const userId = actor.userId
  const db = getDb()
  try {
    await db.$transaction([
      db.vaultAccount.create({
        data: {
          userId,
          kdf: body.password.kdf,
          authHash: hashOf(body.password.authKey),
          wrappedAccountKey: body.password.wrappedAccountKey,
          wrappedSecretKey: body.password.wrappedSecretKey ?? null,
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
  if (!hasOwnLock(body.password.kdf)) await grantUnlock(actor)
  return c.json(await unlockedAnswer(userId, body.password.wrappedAccountKey), 201, noStore)
})

// Starting over: a vault from before the lock of its own is deleted whole, items and all,
// so a new one can be set up in its place. Only for who is signed in to Even, and only
// while Even is still what says whose vault it is: a vault with its own lock is not
// Even's to delete. Nothing is proven here, on purpose: this is also the way on for who
// lost both the master password and the recovery key.
vaultRoutes.delete("/account", async (c) => {
  const actor = c.get("actor")
  if (actor.door !== "even") return c.json({ error: msg(c, "invalidRequest") }, 400)
  const userId = actor.userId
  const db = getDb()
  const account = await db.vaultAccount.findUnique({ where: { userId }, select: { kdf: true } })
  if (!account) return c.json({ error: msg(c, "vaultMissing") }, 404)
  if (hasOwnLock(account.kdf)) return c.json({ error: msg(c, "vaultMoved"), moved: true }, 409, noStore)
  const gone = await db.$transaction(async (tx) => {
    // First, and only a vault that still has no lock of its own: one that got it meanwhile stays whole.
    const { count } = await tx.vaultAccount.deleteMany({ where: { userId, wrappedSecretKey: null } })
    if (!count) return false
    // The person's own vaults go with their items; one shared with others (not built yet) would stay.
    await tx.vault.deleteMany({ where: { members: { some: { userId }, every: { userId } } } })
    await tx.vaultMember.deleteMany({ where: { userId } })
    await tx.vaultUnlock.deleteMany({ where: { session: { userId } } })
    await tx.vaultSession.deleteMany({ where: { userId } })
    return true
  })
  if (!gone) return c.json({ error: msg(c, "vaultMoved"), moved: true }, 409, noStore)
  return c.json({ ok: true }, 200, noStore)
})

// Proving the master password. Ten tries per quarter of an hour, on top of the slow
// derivation every try costs on the device.
vaultRoutes.post("/unlock", async (c) => {
  const body = await parse(c, unlockSchema)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  const actor = c.get("actor")
  const userId = actor.userId
  if (await overLimit(`vault-unlock:${userId}`, 10, 15 * MINUTE))
    return c.json({ error: msg(c, "vaultTooManyTries") }, 429, noStore)
  const account = await getDb().vaultAccount.findUnique({ where: { userId } })
  if (!account) return c.json({ error: msg(c, "vaultMissing") }, 404)
  if (actor.door === "even" && hasOwnLock(account.kdf))
    return c.json({ error: msg(c, "vaultMoved"), moved: true }, 409, noStore)
  if (!sameHash(hashOf(body.authKey), account.authHash))
    return c.json({ error: msg(c, "vaultWrongPassword") }, 403, noStore)
  await grantUnlock(actor)
  return c.json(await unlockedAnswer(userId, account.wrappedAccountKey), 200, noStore)
})

// The same with the recovery key, which is far too long to guess; five tries an hour.
vaultRoutes.post("/recover", async (c) => {
  const body = await parse(c, unlockSchema)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  const actor = c.get("actor")
  const userId = actor.userId
  if (await overLimit(`vault-recover:${userId}`, 5, 60 * MINUTE))
    return c.json({ error: msg(c, "vaultTooManyTries") }, 429, noStore)
  const account = await getDb().vaultAccount.findUnique({ where: { userId } })
  if (!account) return c.json({ error: msg(c, "vaultMissing") }, 404)
  if (actor.door === "even" && hasOwnLock(account.kdf))
    return c.json({ error: msg(c, "vaultMoved"), moved: true }, 409, noStore)
  if (!sameHash(hashOf(body.authKey), account.recoveryAuthHash))
    return c.json({ error: msg(c, "vaultWrongRecoveryKey") }, 403, noStore)
  await grantUnlock(actor)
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
  const userId = c.get("actor").userId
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
  const actor = c.get("actor")
  const userId = actor.userId
  if (await overLimit(`vault-shared:${userId}`, 60, 15 * MINUTE))
    return c.json({ error: msg(c, "vaultTooManyTries") }, 429, noStore)
  const db = getDb()
  // Taken away on the first try, right or wrong: a token is never tried twice.
  const identifier = shareId(hashOf(body.token))
  const found = await db.verification.findFirst({ where: { identifier } })
  if (found) await db.verification.deleteMany({ where: { identifier } })
  if (!found || found.expiresAt < new Date() || found.value !== userId)
    return c.json({ error: msg(c, "vaultLocked"), locked: true }, 423, noStore)
  // A vault with its own lock is not passed on to an Even session: that door is closed.
  const account = await db.vaultAccount.findUnique({ where: { userId }, select: { kdf: true } })
  if (actor.door === "even" && hasOwnLock(account?.kdf))
    return c.json({ error: msg(c, "vaultMoved"), moved: true }, 409, noStore)
  await grantUnlock(actor)
  return c.json({ ok: true }, 200, noStore)
})

vaultRoutes.post("/lock", async (c) => {
  const actor = c.get("actor")
  if (actor.door === "own")
    await getDb().vaultSession.updateMany({ where: { id: actor.sessionId }, data: { unlockedUntil: null } })
  else await getDb().vaultUnlock.deleteMany({ where: { sessionId: actor.sessionId } })
  return c.json({ ok: true }, 200, noStore)
})

// This device leaves the vault's own lock: its token stops working. To come back it
// needs the secret key and the master password again.
vaultRoutes.post("/sign-out", async (c) => {
  const actor = c.get("actor")
  if (actor.door === "own") await getDb().vaultSession.deleteMany({ where: { id: actor.sessionId } })
  return c.json({ ok: true }, 200, noStore)
})

/** A lock changes only for someone who proves the master password or the recovery key, again. */
async function proven(userId: string, proof: { by: "password" | "recovery"; authKey: string }) {
  if (await overLimit(`vault-proof:${userId}`, 10, 15 * MINUTE)) return "limit" as const
  const account = await getDb().vaultAccount.findUnique({ where: { userId } })
  if (!account) return "wrong" as const
  const expected = proof.by === "password" ? account.authHash : account.recoveryAuthHash
  return sameHash(hashOf(proof.authKey), expected) ? account : ("wrong" as const)
}

// A new master password. Every other device has to prove the new one. With a secret key
// in the new lock, a vault that opened through an Even session moves to its own lock:
// no Even session opens it from here on, this one included.
vaultRoutes.put("/password", requireUnlocked, async (c) => {
  const body = await parse(c, changePasswordSchema)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  const actor = c.get("actor")
  const userId = actor.userId
  const account = await proven(userId, body.proof)
  if (account === "limit") return c.json({ error: msg(c, "vaultTooManyTries") }, 429, noStore)
  if (account === "wrong") return c.json({ error: msg(c, "vaultWrongPassword") }, 403, noStore)
  const own = hasOwnLock(body.password.kdf)
  // The way back is closed.
  if (hasOwnLock(account.kdf) && !own) return c.json({ error: msg(c, "invalidRequest") }, 400)
  const db = getDb()
  await db.$transaction([
    db.vaultAccount.update({
      where: { userId },
      data: {
        kdf: body.password.kdf,
        authHash: hashOf(body.password.authKey),
        wrappedAccountKey: body.password.wrappedAccountKey,
        wrappedSecretKey: body.password.wrappedSecretKey ?? null,
      },
    }),
    own
      ? db.vaultUnlock.deleteMany({ where: { session: { userId } } })
      : db.vaultUnlock.deleteMany({ where: { session: { userId }, sessionId: { not: actor.sessionId } } }),
    db.vaultSession.updateMany({
      where: { userId, id: { not: actor.door === "own" ? actor.sessionId : "" } },
      data: { unlockedUntil: null },
    }),
  ])
  return c.json({ ok: true }, 200, noStore)
})

// A new recovery key; the old one stops working here.
vaultRoutes.put("/recovery", requireUnlocked, async (c) => {
  const body = await parse(c, renewRecoverySchema)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  const userId = c.get("actor").userId
  const account = await proven(userId, body.proof)
  if (account === "limit") return c.json({ error: msg(c, "vaultTooManyTries") }, 429, noStore)
  if (account === "wrong") return c.json({ error: msg(c, "vaultWrongPassword") }, 403, noStore)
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
  const userId = c.get("actor").userId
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
  const userId = c.get("actor").userId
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
  if (!(await setDeleted(c.get("actor").userId, id.data, new Date()))) return c.json({ error: msg(c, "vaultMissing") }, 404)
  return c.json({ ok: true }, 200, noStore)
})

vaultRoutes.post("/items/:id/restore", requireUnlocked, async (c) => {
  const id = itemId.safeParse(c.req.param("id"))
  if (!id.success) return c.json({ error: msg(c, "invalidRequest") }, 400)
  if (!(await setDeleted(c.get("actor").userId, id.data, null))) return c.json({ error: msg(c, "vaultMissing") }, 404)
  return c.json({ ok: true }, 200, noStore)
})

// For good: only from the bin.
vaultRoutes.delete("/items/:id", requireUnlocked, async (c) => {
  const id = itemId.safeParse(c.req.param("id"))
  if (!id.success) return c.json({ error: msg(c, "invalidRequest") }, 400)
  const gone = await getDb().vaultItem.deleteMany({
    where: { id: id.data, ...mine(c.get("actor").userId), deletedAt: { not: null } },
  })
  if (gone.count === 0) return c.json({ error: msg(c, "vaultMissing") }, 404)
  return c.json({ ok: true }, 200, noStore)
})

// ─── Share links: a copy of an item for whoever has the link (vault-core share.ts) ───
// Opening one is in share-routes.ts: whoever does has no vault here.

/** Links that still work, per person. */
const MAX_SHARES = 200

const wireShare = (share: {
  id: string
  vaultId: string
  about: string
  once: boolean
  opens: number
  openedAt: Date | null
  createdAt: Date
  expiresAt: Date
}): SharedLink => ({
  id: share.id,
  vaultId: share.vaultId,
  about: share.about,
  once: share.once,
  opens: share.opens,
  openedAt: share.openedAt?.toISOString() ?? null,
  createdAt: share.createdAt.toISOString(),
  expiresAt: share.expiresAt.toISOString(),
})

vaultRoutes.get("/shares", requireUnlocked, async (c) => {
  await forgetOldShares()
  const shares = await getDb().vaultShare.findMany({
    where: { userId: c.get("actor").userId },
    omit: { data: true, authHash: true },
    orderBy: { createdAt: "desc" },
  })
  return c.json({ shares: shares.map(wireShare) }, 200, noStore)
})

vaultRoutes.post("/shares", requireUnlocked, async (c) => {
  const body = await parse(c, createShareSchema)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  const userId = c.get("actor").userId
  if (await overLimit(`vault-share-link:${userId}`, 30, 15 * MINUTE))
    return c.json({ error: msg(c, "vaultTooManyTries") }, 429, noStore)
  const db = getDb()
  const member = await db.vaultMember.findUnique({ where: { vaultId_userId: { vaultId: body.vaultId, userId } } })
  if (!member) return c.json({ error: msg(c, "invalidRequest") }, 400)
  await forgetOldShares()
  if ((await db.vaultShare.count({ where: { userId } })) >= MAX_SHARES)
    return c.json({ error: msg(c, "shareFull") }, 409, noStore)
  try {
    const share = await db.vaultShare.create({
      data: {
        id: body.id,
        userId,
        vaultId: body.vaultId,
        authHash: hashOf(body.authKey),
        data: body.data,
        about: body.about,
        once: body.once,
        expiresAt: new Date(Date.now() + body.hours * 60 * MINUTE),
      },
    })
    return c.json({ share: wireShare(share) }, 201, noStore)
  } catch {
    return c.json({ error: msg(c, "saveFailed") }, 409, noStore)
  }
})

// Stops a link: the copy is gone at once.
vaultRoutes.delete("/shares/:id", requireUnlocked, async (c) => {
  const id = itemId.safeParse(c.req.param("id"))
  if (!id.success) return c.json({ error: msg(c, "invalidRequest") }, 400)
  const gone = await getDb().vaultShare.deleteMany({ where: { id: id.data, userId: c.get("actor").userId } })
  if (gone.count === 0) return c.json({ error: msg(c, "shareGone") }, 404)
  return c.json({ ok: true }, 200, noStore)
})
