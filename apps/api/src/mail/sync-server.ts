import { createHash } from "node:crypto"
import { idempotencyKeys, tasks } from "@trigger.dev/sdk"
import { getDb, type MailAccount } from "@even/db"
import {
  isRateLimited,
  SyncCursorExpiredError,
  type MailMessageData,
  type SyncPage,
} from "@even/mail-core/provider"
import { splitOf, type MailSplit } from "@even/mail-core/split"
import type { MailSyncResult } from "@even/mail-core/types"
import {
  listeningUsers,
  MailAccountNotFoundError,
  ownedAccount,
  withAccessToken,
  type MailViewer,
} from "./accounts-server"
import { isNews, pushEnabled, pushNewMail } from "./push-server"
import { screenedIds, sweepBlocked } from "./screener-server"
import type { mailBackfill } from "../../trigger/mail-backfill"
import { afterSync } from "./evi-index-server"

/** How far back mail is kept: a year, for every synced folder. */
const WINDOW_MS = 365 * 24 * 60 * 60 * 1000
/**
 * Stops starting new pages after this. Well within the 30s function limit, and
 * short enough that a first sync shows its mail in steps instead of all at the end.
 */
const BUDGET_MS = 8 * 1000
/** Outlives a function killed at its limit, so a crash cannot block sync for long. */
const LOCK_MS = 45 * 1000

const messageId = (accountId: string, providerMessageId: string) =>
  createHash("sha256").update(`${accountId}:${providerMessageId}`).digest("base64url")

const windowStart = () => new Date(Date.now() - WINDOW_MS)

/** The addresses split off a mailbox: their mail is stored under them instead. */
const splitsOf = (accountId: string): Promise<MailSplit[]> =>
  getDb().mailAccount.findMany({ where: { parentId: accountId }, select: { id: true, email: true } })

function toRow(account: MailAccount, splits: MailSplit[], message: MailMessageData) {
  const { to, cc: _cc, ...data } = message
  const accountId = splitOf(message, account.email, splits)?.id ?? account.id
  return {
    ...data,
    toAddresses: to,
    id: messageId(accountId, data.providerMessageId),
    accountId,
  }
}

/** Saves a page and its cursor as one unit, so a crash replays it instead of losing it. */
async function applyPage(account: MailAccount, splits: MailSplit[], page: SyncPage, since: Date) {
  const db = getDb()
  // Graph reports read-state changes on older mail too; those stay outside the window.
  const rows = page.upserts.filter((item) => item.receivedAt >= since).map((item) => toRow(account, splits, item))
  // A message may sit under the mailbox or under any address split off it.
  const everywhere = (providerMessageId: string) =>
    [account, ...splits].map((owner) => messageId(owner.id, providerMessageId))
  const removed = page.removals.flatMap(everywhere)
  // What might ring a phone: only mail not seen here before, and only when someone listens.
  const candidates = pushEnabled() ? rows.filter((row) => isNews(row)) : []
  const known = candidates.length
    ? await db.mailMessage.findMany({ where: { id: { in: candidates.map((row) => row.id) } }, select: { id: true } })
    : []
  await db.$transaction([
    db.mailMessage.deleteMany({ where: { id: { in: rows.flatMap((row) => everywhere(row.providerMessageId)) } } }),
    // Left one folder can mean moved to another, whose sync may have run first.
    db.mailMessage.deleteMany({
      where: { id: { in: removed }, ...(page.removalFolder && { folder: page.removalFolder }) },
    }),
    db.mailMessage.createMany({ data: rows }),
    db.mailAccount.update({
      where: { id: account.id },
      data: { syncCursor: page.cursor, syncSince: since },
    }),
  ])
  const seen = new Set(known.map((row) => row.id))
  const news = candidates.filter((row) => !seen.has(row.id))
  // Everyone who has this mailbox hears of it, in whichever organization they keep it, unless they turned it off.
  for (const accountId of new Set(news.map((row) => row.accountId))) {
    const here = news.filter((row) => row.accountId === accountId)
    for (const userId of await listeningUsers(accountId))
      await pushUnscreened(userId, here).catch((error) =>
        console.error("Push for new mail failed", error instanceof Error ? error.message : "unknown")
      )
  }
  return rows.length + page.removals.length
}

/** Rings for new mail, except what the user's screener holds back: a stranger doesn't get to ring. */
async function pushUnscreened(userId: string, mail: Parameters<typeof pushNewMail>[1]) {
  const held = await screenedIds(userId, mail.map((item) => item.id))
  await pushNewMail(userId, mail.filter((item) => !held.has(item.id)))
}

/** Rows from the abandoned sync could never be corrected, so a full sync starts empty. */
async function restart(account: MailAccount, splits: MailSplit[], since: Date) {
  const db = getDb()
  await db.$transaction([
    db.mailMessage.deleteMany({ where: { accountId: { in: [account, ...splits].map((owner) => owner.id) } } }),
    db.mailAccount.update({
      where: { id: account.id },
      data: { syncCursor: null, syncSince: since },
    }),
  ])
}

async function acquireLock(accountId: string) {
  const now = new Date()
  const { count } = await getDb().mailAccount.updateMany({
    where: {
      id: accountId,
      OR: [{ syncLockedUntil: null }, { syncLockedUntil: { lt: now } }],
    },
    data: { syncLockedUntil: new Date(now.getTime() + LOCK_MS) },
  })
  return count === 1
}

/**
 * Has Trigger.dev fetch a just-connected mailbox's past year in the background.
 * Without its key (development) the app's own sync does it while it is open.
 */
export async function startBackfill(accountId: string) {
  if (!process.env.TRIGGER_SECRET_KEY) return
  try {
    // A second connect of the same mailbox within the hour joins the run under way.
    const idempotencyKey = await idempotencyKeys.create(`backfill:${accountId}`, { scope: "global" })
    await tasks.trigger<typeof mailBackfill>("mail-backfill", { accountId }, {
      idempotencyKey,
      idempotencyKeyTTL: "1h",
      tags: ["mail-backfill"],
      region: "eu-central-1",
    })
  } catch (error) {
    console.error("Starting a mailbox backfill failed", error)
  }
}

const stored = (accountId: string) => getDb().mailMessage.count({ where: { accountId } })

/** Advances one of the viewer's mailboxes for as long as the time budget allows. */
export async function syncAccount(viewer: MailViewer, id: string): Promise<MailSyncResult> {
  return syncMailbox(await ownedAccount(viewer, id))
}

/**
 * Advances a mailbox, whoever asked: the app of anyone who has it, a webhook or
 * the background fetch. The lock keeps it to one sync at a time, so a mailbox in
 * several lists is still fetched once.
 */
export async function syncMailbox(account: MailAccount): Promise<MailSyncResult> {
  // A split-off address is filled by the mailbox its mail arrives in.
  const holder = account.parentId
    ? await getDb().mailAccount.findUnique({ where: { id: account.parentId } })
    : account
  if (!holder) throw new MailAccountNotFoundError()
  const result = await syncRound(holder)
  await afterSync(holder, result.changed)
  // New mail from someone blocked is put away at the provider too, so it is gone everywhere.
  if (result.changed > 0)
    await splitsOf(holder.id)
      .then((splits) => sweepBlocked([holder.id, ...splits.map((split) => split.id)]))
      .catch((error) => console.error("Putting away blocked mail failed", error instanceof Error ? error.message : "unknown"))
  // Not caught up: how much is in, so the app can show how far along it is.
  return result.done ? result : { ...result, stored: await stored(account.id) }
}

async function syncRound(account: MailAccount): Promise<MailSyncResult> {
  if (!(await acquireLock(account.id))) return { done: false, busy: true, rateLimited: false, changed: 0 }

  try {
    return await withAccessToken(account, async (provider, token) => {
      let cursor = account.syncCursor
      let since = account.syncSince ?? windowStart()
      let changed = 0
      // A mailbox just connected: answer after the first page, so its newest mail shows at once.
      const fresh = !cursor
      const deadline = Date.now() + BUDGET_MS
      const splits = await splitsOf(account.id)

      while (Date.now() < deadline) {
        let page: SyncPage
        try {
          page = await provider.syncPage(token, { cursor, since })
        } catch (error) {
          if (isRateLimited(error)) return { done: false, busy: false, rateLimited: true, changed }
          if (!(error instanceof SyncCursorExpiredError) || !cursor) throw error
          cursor = null
          since = windowStart()
          await restart(account, splits, since)
          continue
        }
        changed += await applyPage(account, splits, page, since)
        cursor = page.cursor
        if (page.done) return { done: true, busy: false, rateLimited: false, changed }
        if (fresh && changed > 0) return { done: false, busy: false, rateLimited: false, changed }
      }
      return { done: false, busy: false, rateLimited: false, changed }
    })
  } finally {
    await getDb().mailAccount.update({
      where: { id: account.id },
      data: { syncLockedUntil: null },
    })
  }
}
