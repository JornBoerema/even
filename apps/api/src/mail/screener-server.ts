import { getDb, Prisma } from "@even/db"
import type { MailScreenerRule, MailSenderView } from "@even/mail-core/types"
import { notifyMailChanged } from "../lib/realtime"
import { visibleAccounts, type MailViewer } from "./accounts-server"
import { screened, screeningOf } from "./screener-sql"
import { actOnConversation, threadLines } from "./threads-server"

/** The senders shown waiting: more than anyone decides on in one go. */
const MAX_WAITING = 150
/** Within the function limit, with room for the answer; the rest is the next round. */
const BUDGET_MS = 20_000
const CONCURRENCY = 4
/** Blocked mail put away after one sync; what is left goes after the next. */
const SWEEP_THREADS = 20

export type ScreenerDecision = "allowed" | "blocked"

type WaitingRow = Omit<MailSenderView, "latest" | "thread"> & { latest: Date; accountId: string; threadId: string | null }

/**
 * Who waits in the screener: senders the user doesn't know yet, with what they
 * sent, newest first. Empty while the screener is off.
 */
export async function listScreened(viewer: MailViewer, accountId?: string): Promise<MailSenderView[]> {
  const screening = await screeningOf(viewer.userId)
  if (!screening) return []
  const visible = await visibleAccounts(viewer)
  const accountIds = visible.map((account) => account.id).filter((id) => !accountId || id === accountId)
  if (accountIds.length === 0) return []
  const rows = await getDb().$queryRaw<WaitingRow[]>`
    WITH ${screening.cte}
    SELECT lower(m.from_email) AS email,
      (array_agg(m.from_name ORDER BY m.received_at DESC) FILTER (WHERE m.from_name IS NOT NULL))[1] AS name,
      count(*)::int AS messages,
      (count(*) FILTER (WHERE NOT m.is_read))::int AS unread,
      count(DISTINCT coalesce(m.thread_id, m.id))::int AS conversations,
      max(m.received_at) AS latest,
      (array_agg(m.provider_message_id ORDER BY m.received_at DESC))[1] AS "providerMessageId",
      (array_agg(m.account_id ORDER BY m.received_at DESC))[1] AS "accountId",
      (array_agg(m.thread_id ORDER BY m.received_at DESC))[1] AS "threadId"
    FROM mail_messages m
    WHERE m.account_id IN (${Prisma.join(accountIds)}) AND m.folder = 'inbox' AND ${screened("m")}
      AND NOT EXISTS (
        SELECT 1 FROM mail_sender_rules rule
        WHERE rule.user_id = ${viewer.userId} AND rule.email = lower(m.from_email) AND rule.decision = 'blocked'
      )
    GROUP BY lower(m.from_email)
    ORDER BY max(m.received_at) DESC
    LIMIT ${MAX_WAITING}
  `
  const threads = await threadLines(
    viewer,
    rows.flatMap((row) => (row.threadId ? [{ accountId: row.accountId, threadId: row.threadId }] : []))
  )
  return rows.map(({ accountId: id, threadId, ...row }) => ({
    ...row,
    latest: row.latest.toISOString(),
    thread: (threadId && threads.get(`${id}:${threadId}`)) || null,
  }))
}

/** Everyone the user decided on, newest decision first. */
export async function listRules(userId: string): Promise<MailScreenerRule[]> {
  const rules = await getDb().mailSenderRule.findMany({ where: { userId }, orderBy: { createdAt: "desc" } })
  return rules.map((rule) => ({
    email: rule.email,
    decision: rule.decision === "blocked" ? "blocked" : "allowed",
    createdAt: rule.createdAt.toISOString(),
  }))
}

/** Lets a sender in or blocks them; null forgets the decision, so they are judged as new again. */
export async function decide(userId: string, email: string, decision: ScreenerDecision | null) {
  const db = getDb()
  const address = email.trim().toLowerCase()
  if (decision === null) await db.mailSenderRule.deleteMany({ where: { userId, email: address } })
  else
    await db.mailSenderRule.upsert({
      where: { userId_email: { userId, email: address } },
      create: { userId, email: address, decision },
      // A changed mind counts from now: mail that came before stays where it is.
      update: { decision, createdAt: new Date() },
    })
  await notifyMailChanged(userId).catch(() => undefined)
}

/** Out of the inbox and nothing left to read: where blocked mail goes. Nothing is thrown away. */
async function putAway(conversation: Parameters<typeof actOnConversation>[0]) {
  await actOnConversation(conversation, "read")
  await actOnConversation(conversation, "archive")
}

/**
 * Blocks a sender and puts away what they sent so far, a round at a time: as
 * many conversations as fit in the time budget. The app calls again while some remain.
 */
export async function blockSender(viewer: MailViewer, email: string): Promise<{ handled: number; remaining: number }> {
  const db = getDb()
  const deadline = Date.now() + BUDGET_MS
  const address = email.trim().toLowerCase()
  const known = await db.mailSenderRule.findUnique({ where: { userId_email: { userId: viewer.userId, email: address } } })
  if (known?.decision !== "blocked") await decide(viewer.userId, address, "blocked")
  const active = await visibleAccounts(viewer, { active: true })
  const accounts = new Map(active.map((account) => [account.id, account]))
  const messages = await db.mailMessage.findMany({
    where: {
      accountId: { in: [...accounts.keys()] },
      folder: "inbox",
      fromEmail: { equals: address, mode: "insensitive" },
      threadId: { not: null },
    },
    select: { accountId: true, threadId: true },
    orderBy: { receivedAt: "desc" },
  })
  const threads = [...new Map(messages.map((row) => [`${row.accountId}:${row.threadId}`, row])).values()]

  let handled = 0
  for (let start = 0; start < threads.length && Date.now() < deadline; start += CONCURRENCY) {
    const results = await Promise.allSettled(
      threads.slice(start, start + CONCURRENCY).map(({ accountId, threadId }) => {
        const account = accounts.get(accountId)
        return account ? putAway({ account, threadId: threadId! }) : Promise.resolve()
      })
    )
    handled += results.filter((result) => result.status === "fulfilled").length
    for (const result of results)
      if (result.status === "rejected") console.error("Putting away a blocked sender's conversation failed", result.reason)
  }
  if (handled > 0) await notifyMailChanged(viewer.userId).catch(() => undefined)
  return { handled, remaining: Math.max(0, threads.length - handled) }
}

/**
 * Puts away mail that arrived from a blocked sender since they were blocked, in
 * the mailboxes given (a mailbox and the addresses split off it). Anyone who has
 * the mailbox and blocked the sender counts; a conversation with mail from
 * someone else in it stays.
 */
export async function sweepBlocked(accountIds: string[]) {
  if (accountIds.length === 0) return 0
  const db = getDb()
  const threads = await db.$queryRaw<{ accountId: string; threadId: string }[]>`
    SELECT DISTINCT m.account_id AS "accountId", m.thread_id AS "threadId"
    FROM mail_messages m
    WHERE m.account_id IN (${Prisma.join(accountIds)}) AND m.folder = 'inbox'
      AND m.thread_id IS NOT NULL AND m.from_email IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM mail_sender_rules rule
        JOIN mail_connections connection ON connection.user_id = rule.user_id AND connection.account_id = m.account_id
        JOIN mail_preferences preferences ON preferences.user_id = rule.user_id AND preferences.screener
        WHERE rule.decision = 'blocked' AND rule.email = lower(m.from_email) AND m.received_at >= rule.created_at
          AND NOT EXISTS (
            SELECT 1 FROM mail_messages beside
            WHERE beside.account_id = m.account_id AND beside.thread_id = m.thread_id
              AND beside.folder NOT IN ('spam', 'trash')
              AND (beside.from_email IS NULL OR NOT EXISTS (
                SELECT 1 FROM mail_sender_rules also
                WHERE also.user_id = rule.user_id AND also.decision = 'blocked' AND also.email = lower(beside.from_email)
              ))
          )
      )
    LIMIT ${SWEEP_THREADS}
  `
  if (threads.length === 0) return 0
  const accounts = new Map(
    (await db.mailAccount.findMany({ where: { id: { in: accountIds }, status: "active" } })).map((account) => [account.id, account])
  )
  let handled = 0
  for (const { accountId, threadId } of threads) {
    const account = accounts.get(accountId)
    if (!account) continue
    try {
      await putAway({ account, threadId })
      handled += 1
    } catch (error) {
      console.error("Putting away blocked mail failed", error instanceof Error ? error.message : "unknown")
    }
  }
  return handled
}

/** Of these stored messages, the ones the user's screener keeps out of the inbox. */
export async function screenedIds(userId: string, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set()
  const screening = await screeningOf(userId)
  if (!screening) return new Set()
  const rows = await getDb().$queryRaw<{ id: string }[]>`
    WITH ${screening.cte}
    SELECT m.id FROM mail_messages m WHERE m.id IN (${Prisma.join(ids)}) AND ${screened("m")}
  `
  return new Set(rows.map((row) => row.id))
}

/** Unread inbox messages the screener holds back, which the provider's own count includes. */
export async function screenedUnread(userId: string, accountIds: string[]): Promise<number> {
  if (accountIds.length === 0) return 0
  const screening = await screeningOf(userId)
  if (!screening) return 0
  const [row] = await getDb().$queryRaw<{ count: number }[]>`
    WITH ${screening.cte}
    SELECT count(*)::int AS count FROM mail_messages m
    WHERE m.account_id IN (${Prisma.join(accountIds)}) AND m.folder = 'inbox' AND NOT m.is_read AND ${screened("m")}
  `
  return row?.count ?? 0
}
