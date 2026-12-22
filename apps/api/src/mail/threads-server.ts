import { getDb, Prisma, type MailAccount } from "@even/db"
import {
  MAX_SEARCH_HITS,
  rankSearchHits,
  searchWords,
  type MailFolder,
  type MailAddress,
  type MailForward,
  type MailOutgoing,
  type MailReply,
  type MailSearchHit,
  type MailThreadAction,
  type MailThreadDetail,
  type MailThreadMessage,
  type MailThreadsPage,
  type MailThreadView,
} from "@even/mail-core/types"
import { UnsupportedActionError, type MailMessageFolder } from "@even/mail-core/provider"
import { defer } from "../lib/defer"
import { screened, screeningOf } from "./screener-sql"
import { screenedUnread } from "./screener-server"
import {
  ownedAccount,
  visibleAccountIds,
  visibleAccounts,
  withAccessToken,
  withoutSplits,
  type MailViewer,
} from "./accounts-server"

export class InvalidThreadCursorError extends Error {}
export class MailMessageNotFoundError extends Error {}

const PAGE_SIZE = 50

function parseCursor(cursor: string) {
  const separator = cursor.indexOf("|")
  const receivedAt = new Date(cursor.slice(0, separator))
  const id = cursor.slice(separator + 1)
  if (separator < 1 || !id || Number.isNaN(receivedAt.getTime()))
    throw new InvalidThreadCursorError()
  return { receivedAt, id }
}

type ThreadRow = Omit<MailThreadView, "receivedAt" | "to"> & { receivedAt: Date; to: MailAddress[] }

/** Conversations newest first, across every mailbox or the one in `accountId`. */
export async function listThreads(
  viewer: MailViewer,
  {
    accountId,
    cursor,
    folder = "inbox",
    unreadOnly,
    pinnedOnly,
    limit = PAGE_SIZE,
  }: {
    accountId?: string
    cursor?: string
    /** The inbox, another synced folder, or starred mail from any of them but spam and trash. */
    folder?: "inbox" | MailFolder
    unreadOnly?: boolean
    /** Only the conversations pinned to the top. */
    pinnedOnly?: boolean
    limit?: number
  }
): Promise<MailThreadsPage> {
  const position = cursor ? parseCursor(cursor) : null
  // A hidden mailbox stays out of the shared lists; opened on its own it still shows.
  const visible = await visibleAccountIds(viewer, { shown: !accountId })
  const accountIds = accountId ? visible.filter((id) => id === accountId) : visible
  if (accountIds.length === 0) return { threads: [], nextCursor: null }
  // A conversation is grouped within the folder, so a line describes what is there.
  const folderFilter =
    folder === "starred"
      ? Prisma.sql`AND folder NOT IN ('spam', 'trash')`
      : Prisma.sql`AND folder = ${folder}::mail_message_folder`
  const starredOnly = folder === "starred" ? Prisma.sql`AND any_starred` : Prisma.empty
  const pinnedFilter = pinnedOnly
    ? Prisma.sql`AND (account_id, coalesce(thread_id, id)) IN (SELECT account_id, thread_id FROM mail_pins WHERE user_id = ${viewer.userId})`
    : Prisma.empty
  const after = position
    ? Prisma.sql`AND (received_at < ${position.receivedAt} OR (received_at = ${position.receivedAt} AND id < ${position.id}))`
    : Prisma.empty

  // With the screener on, mail from senders the user doesn't know yet stays out of the inbox.
  const screening = folder === "inbox" ? await screeningOf(viewer.userId) : null
  const withScreening = screening ? Prisma.sql`WITH ${screening.cte}` : Prisma.empty
  const unscreened = screening ? Prisma.sql`AND NOT ${screened("m")}` : Prisma.empty

  const rows = await getDb().$queryRaw<ThreadRow[]>`
    ${withScreening}
    SELECT id,
      account_id AS "accountId",
      subject,
      snippet,
      from_name AS "fromName",
      from_email AS "fromEmail",
      received_at AS "receivedAt",
      all_read AS "isRead",
      any_starred AS "isStarred",
      any_attachment AS "hasAttachments",
      message_count::int AS "messageCount",
      to_addresses AS "to"
    FROM (
      SELECT *,
        row_number() OVER (conversation ORDER BY received_at DESC, id DESC) AS position,
        count(*) OVER conversation AS message_count,
        bool_and(is_read) OVER conversation AS all_read,
        bool_or(is_starred) OVER conversation AS any_starred,
        bool_or(has_attachments) OVER conversation AS any_attachment
      FROM mail_messages m
      WHERE account_id IN (${Prisma.join(accountIds)}) ${folderFilter} ${pinnedFilter} ${unscreened}
      WINDOW conversation AS (PARTITION BY account_id, coalesce(thread_id, id))
    ) grouped
    WHERE position = 1 ${after} ${starredOnly} ${unreadOnly ? Prisma.sql`AND NOT all_read` : Prisma.empty}
    ORDER BY received_at DESC, id DESC
    LIMIT ${limit + 1}
  `
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  return {
    // Recipients only matter where lines name them instead of the sender.
    threads: page.map(({ to, ...row }) => ({
      ...row,
      receivedAt: row.receivedAt.toISOString(),
      ...(folder === "sent" && { to }),
    })),
    nextCursor: rows.length > limit && last ? `${last.receivedAt.toISOString()}|${last.id}` : null,
  }
}

/**
 * Unread inbox mail as Gmail and Outlook count it: messages, over the whole
 * mailbox, not just the year that is synced. A mailbox the provider doesn't
 * answer for falls back to its synced unread conversations. The newest few
 * unread conversations come along for notifications.
 */
export async function unreadSummary(viewer: MailViewer) {
  const db = getDb()
  const all = await visibleAccounts(viewer, { active: true })
  const shownIds = new Set((await visibleAccounts(viewer, { active: true, shown: true })).map((account) => account.id))
  const accounts = all.filter((account) => shownIds.has(account.id))
  const visible = new Set(accounts.map((account) => account.id))
  // The provider counts a mailbox whole: a hidden split-off address of a shown one comes off again.
  const hiddenSplits = all.filter((account) => !shownIds.has(account.id) && account.parentId && visible.has(account.parentId))
  const counts = await Promise.all(
    accounts.map(async (account) => {
      // The provider counts a mailbox whole, mail for its split-off addresses included.
      if (account.parentId && visible.has(account.parentId)) return 0
      try {
        if (account.parentId) throw new Error("Counted from what is synced")
        return (await withAccessToken(account, (provider, token) => provider.inboxSummary(token))).unread
      } catch {
        const [synced] = await db.$queryRaw<{ count: number }[]>`
          SELECT count(*)::int AS count FROM (
            SELECT 1 FROM mail_messages
            WHERE account_id = ${account.id} AND folder = 'inbox'
            GROUP BY coalesce(thread_id, id)
            HAVING NOT bool_and(is_read)
          ) unread
        `
        return synced?.count ?? 0
      }
    })
  )
  const { threads } = await listThreads(viewer, { unreadOnly: true, limit: 5 })
  // The providers count what waits in the screener too; the badge is about the inbox as shown here.
  const waiting = await screenedUnread(viewer.userId, [...visible])
  const hiddenUnread =
    hiddenSplits.length === 0
      ? 0
      : await db.mailMessage.count({
          where: { accountId: { in: hiddenSplits.map((account) => account.id) }, folder: "inbox", isRead: false },
        })
  return {
    count: Math.max(0, counts.reduce((sum, count) => sum + count, 0) - waiting - hiddenUnread),
    latest: threads,
  }
}

/**
 * A conversation in one of the viewer's mailboxes; `userId` is the viewer, who pays
 * for any AI used on it. `hidden` when it was found in spam or trash, which normal
 * reading leaves out.
 */
export type Conversation = { account: MailAccount; threadId: string; userId: string; hidden?: boolean }

/** A conversation in a mailbox, whoever looks at it. */
export type MailboxThread = Pick<Conversation, "account" | "threadId">

export async function ownedMessage(viewer: MailViewer, messageId: string): Promise<Conversation> {
  const message = await getDb().mailMessage.findFirst({
    where: { id: messageId, accountId: { in: await visibleAccountIds(viewer) } },
    include: { account: true },
  })
  if (!message?.threadId) throw new MailMessageNotFoundError()
  return {
    account: message.account,
    threadId: message.threadId,
    userId: viewer.userId,
    hidden: message.folder === "spam" || message.folder === "trash",
  }
}

/** A conversation by its provider id, such as one search found outside the synced inbox. */
export async function ownedConversation(viewer: MailViewer, accountId: string, threadId: string): Promise<Conversation> {
  return { account: await ownedAccount(viewer, accountId), threadId, userId: viewer.userId }
}

/** Reads a conversation live from the provider. Nothing from it is written to the database. */
export async function readConversation(
  { account, threadId }: MailboxThread,
  options?: { includeHidden?: boolean }
): Promise<MailThreadDetail> {
  const messages = await withAccessToken(account, (provider, token) => provider.getThread(token, threadId, options))
  defer(() => correctAttachmentFlags(account.id, messages))
  return { messages }
}

/**
 * The list's paperclip follows what the conversation turned out to hold, so a mail
 * synced with a wrong guess is right once it has been opened.
 */
async function correctAttachmentFlags(accountId: string, messages: MailThreadMessage[]) {
  const db = getDb()
  for (const hasAttachments of [true, false]) {
    const ids = messages.filter((message) => message.attachments.length > 0 === hasAttachments).map((message) => message.id)
    if (ids.length === 0) continue
    await db.mailMessage.updateMany({
      where: { accountId, providerMessageId: { in: ids }, hasAttachments: !hasAttachments },
      data: { hasAttachments },
    })
  }
}

/** Changes the mailbox first; the list only follows once the provider has accepted it. */
/** Which of a conversation's synced messages an action is about. */
const AFFECTS: Partial<Record<MailThreadAction, MailMessageFolder[]>> = {
  archive: ["inbox"],
  inbox: ["archive", "spam", "trash"],
  spam: ["inbox", "archive"],
  // Only what is already in the trash or spam; sent copies elsewhere stay.
  delete: ["trash", "spam"],
}

/**
 * Changes the mailbox first; the list only follows once the provider has accepted
 * it. The next sync then confirms where everything ended up.
 */
export async function actOnConversation({ account, threadId }: MailboxThread, action: MailThreadAction) {
  const db = getDb()
  const where = {
    accountId: account.id,
    threadId,
    ...(AFFECTS[action] && { folder: { in: AFFECTS[action] } }),
  }
  const rows = await db.mailMessage.findMany({ where, select: { providerMessageId: true } })
  // Deleting for good only ever touches synced copies known to be in the trash or spam.
  if (action === "delete" && rows.length === 0) return
  await withAccessToken(account, async (provider, token) => {
    // Not synced, like mail older than the window: ask the provider.
    const messageIds =
      rows.length > 0
        ? rows.map((row) => row.providerMessageId)
        : (await provider.getThread(token, threadId, { includeHidden: true })).map((message) => message.id)
    await provider.applyThreadAction(token, { threadId, messageIds, action })
  })
  // Pinned means pinned in the inbox: leaving it lets go.
  if (action === "archive" || action === "trash" || action === "spam" || action === "delete")
    await getDb().mailPin.deleteMany({ where: { accountId: account.id, threadId } })
  if (action === "delete") {
    await db.mailMessage.deleteMany({ where })
    return
  }
  const data =
    action === "spam"
      ? { folder: "spam" as const }
      : action === "archive"
      ? { folder: "archive" as const }
      : action === "trash"
        ? { folder: "trash" as const }
        : action === "inbox"
          ? { folder: "inbox" as const }
          : action === "star" || action === "unstar"
            ? { isStarred: action === "star" }
            : { isRead: action === "read" }
  await db.mailMessage.updateMany({ where, data })
}

const sender = (account: { email: string; displayName: string | null }) => ({
  name: account.displayName,
  email: account.email,
})

export async function replyInConversation({ account, threadId }: Conversation, reply: MailReply) {
  await withAccessToken(account, (provider, token) =>
    provider.reply(token, { ...reply, threadId, from: sender(account) })
  )
}

export async function forwardFromConversation({ account }: Conversation, forward: MailForward) {
  await withAccessToken(account, (provider, token) =>
    provider.forward(token, { ...forward, from: sender(account) })
  )
}

export async function attachmentInConversation(
  { account }: Conversation,
  input: { messageId: string; attachmentId: string }
) {
  return withAccessToken(account, (provider, token) => provider.getAttachment(token, input))
}

export async function readThread(viewer: MailViewer, messageId: string) {
  const conversation = await ownedMessage(viewer, messageId)
  return readConversation(conversation, { includeHidden: conversation.hidden })
}

export const actOnThread = async (viewer: MailViewer, messageId: string, action: MailThreadAction) =>
  actOnConversation(await ownedMessage(viewer, messageId), action)

export const replyToThread = async (viewer: MailViewer, messageId: string, reply: MailReply) =>
  replyInConversation(await ownedMessage(viewer, messageId), reply)

export const forwardThread = async (viewer: MailViewer, messageId: string, forward: MailForward) =>
  forwardFromConversation(await ownedMessage(viewer, messageId), forward)

export const readAttachment = async (
  viewer: MailViewer,
  messageId: string,
  input: { messageId: string; attachmentId: string }
) => attachmentInConversation(await ownedMessage(viewer, messageId), input)

export async function sendMessage(viewer: MailViewer, accountId: string, outgoing: MailOutgoing) {
  const account = await ownedAccount(viewer, accountId)
  await withAccessToken(account, (provider, token) =>
    provider.send(token, { ...outgoing, from: sender(account) })
  )
}

/** Conversations in the inbox list open as that row, so the list can show it. */
async function withSyncedIds(accountIds: string[], hits: MailSearchHit[]) {
  if (hits.length === 0) return hits
  const synced = await getDb().mailMessage.findMany({
    where: { accountId: { in: accountIds }, OR: hits.map((hit) => ({ accountId: hit.accountId, threadId: hit.threadId })) },
    orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
    select: { id: true, accountId: true, threadId: true },
  })
  const newest = new Map<string, string>()
  for (const row of synced) {
    const key = `${row.accountId}:${row.threadId}`
    if (!newest.has(key)) newest.set(key, row.id)
  }
  return hits.map((hit) => {
    const messageId = newest.get(`${hit.accountId}:${hit.threadId}`)
    return messageId ? { ...hit, messageId } : hit
  })
}

/** Searches every active mailbox live. A mailbox that fails is reported, not fatal. */
export async function searchMail(viewer: MailViewer, query: string) {
  const accounts = withoutSplits(await visibleAccounts(viewer, { active: true }))
  const results = await Promise.allSettled(
    accounts.map((account) =>
      withAccessToken(account, (provider, token) => provider.search(token, query)).then((hits) =>
        hits.map((hit): MailSearchHit => ({ ...hit, accountId: account.id }))
      )
    )
  )
  for (const result of results)
    if (result.status === "rejected")
      console.error("Mail search failed", result.reason instanceof Error ? result.reason.message : "unknown")
  const hits = rankSearchHits(
    query,
    results.flatMap((result) => (result.status === "fulfilled" ? result.value : []))
  )
  return {
    hits: await withSyncedIds(accounts.map((account) => account.id), hits),
    failedAccounts: accounts.flatMap((account, index) =>
      results[index]?.status === "rejected" ? [account.id] : []
    ),
  }
}

/**
 * Instant matches on what is already synced: sender and subject of the inbox.
 * Shown while the providers search, which also look through the text.
 */
export async function quickSearch(viewer: MailViewer, query: string): Promise<MailSearchHit[]> {
  const words = searchWords(query)
  if (words.length === 0) return []
  const contains = (word: string) => ({ contains: word, mode: "insensitive" as const })
  const rows = await getDb().mailMessage.findMany({
    where: {
      accountId: { in: await visibleAccountIds(viewer, { shown: true }) },
      folder: { notIn: ["spam", "trash"] },
      AND: words.map((word) => ({
        OR: [{ subject: contains(word) }, { fromName: contains(word) }, { fromEmail: contains(word) }],
      })),
    },
    orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
    take: MAX_SEARCH_HITS * 4,
  })
  const hits = rows.flatMap((row): MailSearchHit[] =>
    row.threadId
      ? [
          {
            accountId: row.accountId,
            threadId: row.threadId,
            subject: row.subject,
            snippet: row.snippet,
            fromName: row.fromName,
            fromEmail: row.fromEmail,
            receivedAt: row.receivedAt.toISOString(),
            isRead: row.isRead,
            hasAttachments: row.hasAttachments,
            messageId: row.id,
          },
        ]
      : []
  )
  return rankSearchHits(query, hits).slice(0, MAX_SEARCH_HITS)
}

export type MailContact = { name: string | null; email: string }

const likeEscape = (value: string) => value.replace(/[\\%_]/g, (char) => `\\${char}`)

/**
 * People who wrote to this user, for completing an address. Most frequent and
 * most recent first; a name or address that starts with what's typed beats one
 * that only contains it. Automated senders are left out.
 */
export async function suggestContacts(viewer: MailViewer, query: string): Promise<MailContact[]> {
  const term = query.trim().toLocaleLowerCase()
  if (!term) return []
  const accountIds = await visibleAccountIds(viewer)
  if (accountIds.length === 0) return []
  const accounts = Prisma.join(accountIds)
  const anywhere = `%${likeEscape(term)}%`
  const start = `${likeEscape(term)}%`
  const word = `% ${likeEscape(term)}%`
  // People who wrote, and people this user wrote to; not the user's own mailboxes.
  return getDb().$queryRaw<MailContact[]>`
    WITH people AS (
      SELECT lower(from_email) AS email, from_name AS name, received_at
      FROM mail_messages
      WHERE account_id IN (${accounts}) AND folder NOT IN ('sent', 'spam') AND from_email IS NOT NULL
      UNION ALL
      SELECT lower(recipient->>'email'), recipient->>'name', received_at
      FROM mail_messages, jsonb_array_elements(to_addresses) AS recipient
      WHERE account_id IN (${accounts}) AND folder = 'sent'
    )
    SELECT email, name FROM (
      SELECT email,
        (array_agg(name ORDER BY received_at DESC) FILTER (WHERE name IS NOT NULL AND name <> ''))[1] AS name,
        count(*) AS uses,
        max(received_at) AS last_seen
      FROM people
      WHERE email IS NOT NULL
        AND email NOT ILIKE '%noreply%'
        AND email NOT ILIKE '%no-reply%'
        AND email NOT ILIKE '%donotreply%'
        AND email !~* '^(notifications?|alerts?|mailer-daemon|postmaster|bounces?|automated|updates?|news|newsletter)[@+]'
        AND email NOT IN (SELECT lower(email) FROM mail_accounts WHERE id IN (${accounts}))
        AND (email ILIKE ${anywhere} OR name ILIKE ${anywhere})
      GROUP BY email
    ) contacts
    ORDER BY (email ILIKE ${start} OR name ILIKE ${start} OR name ILIKE ${word}) DESC, uses DESC, last_seen DESC
    LIMIT 8
  `
}

/** Empties a mailbox's trash for good, one page per call; Outlook only. */
export async function emptyTrash(viewer: MailViewer, accountId: string) {
  const account = await ownedAccount(viewer, accountId)
  // The trash is the whole mailbox's: emptying it from a split-off address would take the rest along.
  if (account.parentId) throw new UnsupportedActionError("Empty the trash of the mailbox this address belongs to")
  const result = await withAccessToken(account, async (provider, token) => {
    if (!provider.emptyTrash) throw new UnsupportedActionError("This mailbox can't delete for good")
    return provider.emptyTrash(token)
  })
  if (result.done)
    await getDb().mailMessage.deleteMany({
      where: { folder: "trash", OR: [{ accountId: account.id }, { account: { parentId: account.id } }] },
    })
  return result
}

/** The newest synced message of each conversation, shaped as a list line, by "accountId:threadId". */
export async function threadLines(viewer: MailViewer, rows: { accountId: string; threadId: string }[]) {
  const views = new Map<string, MailThreadView>()
  if (rows.length === 0) return views
  const messages = await getDb().mailMessage.findMany({
    where: { accountId: { in: await visibleAccountIds(viewer) }, OR: rows.map(({ accountId, threadId }) => ({ accountId, threadId })) },
    orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
  })
  for (const message of messages) {
    const key = `${message.accountId}:${message.threadId}`
    const view = views.get(key)
    if (view) {
      view.messageCount += 1
      view.isRead &&= message.isRead
      continue
    }
    views.set(key, {
      id: message.id,
      accountId: message.accountId,
      subject: message.subject,
      snippet: message.snippet,
      fromName: message.fromName,
      fromEmail: message.fromEmail,
      receivedAt: message.receivedAt.toISOString(),
      isRead: message.isRead,
      isStarred: message.isStarred,
      hasAttachments: message.hasAttachments,
      messageCount: 1,
    })
  }
  return views
}
