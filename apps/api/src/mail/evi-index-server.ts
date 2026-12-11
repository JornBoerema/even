import { idempotencyKeys, tasks } from "@trigger.dev/sdk"
import { getDb, type MailAccount } from "@even/db"
import { htmlToText } from "@even/mail-core/gmail-send"
import { isRateLimited, ReauthRequiredError } from "@even/mail-core/provider"
import type { MailThreadMessage } from "@even/mail-core/types"
import { defer } from "../lib/defer"
import { embed, vectorLiteral } from "../lib/embed"
import { ownedAccount, visibleAccounts, withoutSplits, type MailViewer } from "./accounts-server"
import { readConversation } from "./threads-server"
import type { mailEviIndex } from "../../trigger/mail-evi-index"

/** What a model reads well and a person writes at most, per message. */
const MAX_CONTENT = 12_000
/** The start of a message says what it is about; the embedding reads this much. */
const MAX_EMBEDDED = 4_000
/** Messages per round: one embedding call, a handful of conversations read in parallel. */
const ROUND_MESSAGES = 60
const ROUND_THREADS = 16
const PARALLEL_READS = 4

export type EviIndexRound = { done: boolean; rateLimited: boolean; indexed: number }

export type EviIndexStatus = {
  accountId: string
  email: string
  enabled: boolean
  /** Messages Evi may read: everything synced except spam and trash. */
  total: number
  indexed: number
}

/** A mailbox and the addresses split off it: their mail lives in the same place. */
async function familyOf(accountId: string) {
  const accounts = await getDb().mailAccount.findMany({ where: { OR: [{ id: accountId }, { parentId: accountId }] } })
  return accounts
}

/** Each mailbox in the viewer's list, whether Evi may read it, and how far along that is. */
export async function eviIndexStatus(viewer: MailViewer): Promise<EviIndexStatus[]> {
  const accounts = withoutSplits(await visibleAccounts(viewer))
  if (accounts.length === 0) return []
  const holders = accounts.map((account) => account.parentId ?? account.id)
  const counts = await getDb().$queryRaw<{ holder: string; total: number; indexed: number }[]>`
    select coalesce(a.parent_id, a.id) as holder,
           count(m.id)::int as total,
           count(t.message_id)::int as indexed
    from mail_accounts a
    join mail_messages m on m.account_id = a.id and m.folder not in ('spam', 'trash')
    left join mail_texts t on t.message_id = m.id
    where coalesce(a.parent_id, a.id) = any(${holders})
    group by 1`
  const byHolder = new Map(counts.map((row) => [row.holder, row]))
  // Someone watching the progress gets it moving again if it stopped.
  for (const account of accounts) {
    const row = byHolder.get(account.parentId ?? account.id)
    if (account.eviIndex && row && row.indexed < row.total) defer(() => startEviIndex(account.parentId ?? account.id))
  }
  return accounts.map((account) => {
    const row = byHolder.get(account.parentId ?? account.id)
    return {
      accountId: account.id,
      email: account.email,
      enabled: account.eviIndex,
      total: row?.total ?? 0,
      indexed: row?.indexed ?? 0,
    }
  })
}

/**
 * Lets Evi read a mailbox, or stops it. Stopping forgets every text kept for
 * it at once; allowing starts reading its past year in the background.
 */
export async function setEviIndex(viewer: MailViewer, accountId: string, enabled: boolean) {
  const account = await ownedAccount(viewer, accountId)
  const holderId = account.parentId ?? account.id
  const family = await familyOf(holderId)
  const ids = family.map((member) => member.id)
  const db = getDb()
  await db.mailAccount.updateMany({ where: { id: { in: ids } }, data: { eviIndex: enabled } })
  if (!enabled) await db.mailText.deleteMany({ where: { accountId: { in: ids } } })
  else await startEviIndex(holderId)
}

/**
 * Has Trigger.dev read what is new in a mailbox for Evi. Without its key
 * (development) it runs here, after the response.
 */
export async function startEviIndex(holderId: string) {
  if (!process.env.TRIGGER_SECRET_KEY) {
    // Without Trigger.dev (local development) this process reads, once per mailbox.
    if (readingHere.has(holderId)) return
    readingHere.add(holderId)
    defer(async () => {
      try {
        for (let round = 0, failures = 0; round < 500 && failures < 5; round++) {
          const result = await indexRound(holderId).catch((error: unknown) => {
            failures++
            console.error("Evi's reading round failed", error)
            return { done: false, rateLimited: true, indexed: 0 }
          })
          if (result.done) return
          if (result.rateLimited) await new Promise((resolve) => setTimeout(resolve, 15_000))
        }
      } finally {
        readingHere.delete(holderId)
      }
    })
    return
  }
  try {
    // New mail while a run is under way is picked up by that run; afterwards a new one starts.
    const idempotencyKey = await idempotencyKeys.create(`evi-index:${holderId}`, { scope: "global" })
    await tasks.trigger<typeof mailEviIndex>("mail-evi-index", { accountId: holderId }, {
      idempotencyKey,
      // Asked again within this time (each sync, the settings page watching) it is the same run;
      // a run asked for later waits behind the one still reading (perKey: 1).
      idempotencyKeyTTL: "2m",
      concurrencyKey: holderId,
      tags: ["mail-evi-index"],
      region: "eu-central-1",
    })
  } catch (error) {
    console.error("Starting Evi's reading of a mailbox failed", error)
  }
}

/** New mail came in: Evi reads it too, if the mailbox allows. */
/** Mailboxes this process is reading itself (without Trigger.dev). */
const readingHere = new Set<string>()

/** Whether a mailbox Evi may read still has mail Evi hasn't read. */
async function hasUnread(holderId: string) {
  const [row] = await getDb().$queryRaw<{ unread: boolean }[]>`
    select exists (
      select 1 from mail_accounts a
      join mail_messages m on m.account_id = a.id and m.folder not in ('spam', 'trash')
      left join mail_texts t on t.message_id = m.id
      where coalesce(a.parent_id, a.id) = ${holderId} and t.message_id is null
    ) as unread`
  return Boolean(row?.unread)
}

/**
 * After a sync: new mail is read, and reading that stopped halfway (a restart,
 * a failed run) picks up again, so a mailbox never stays partly read.
 */
export async function afterSync(holder: MailAccount, changed: number) {
  if (!holder.eviIndex) return
  if (changed > 0 || (await hasUnread(holder.id))) await startEviIndex(holder.id)
}

const QUOTE_START = [
  /^(On|Op) .{4,200}\b(wrote|schreef)\b.{0,200}:?\s*$/im,
  /^-{2,}\s*(Original Message|Oorspronkelijk bericht)\s*-{2,}/im,
  /^(From|Van):\s.+\n(Sent|Verzonden|Date|Datum):\s/im,
]
const FORWARD_MARK = /^-{2,}\s*(Forwarded message|Doorgestuurd bericht|Begin forwarded message|Begin doorgestuurd bericht)\s*:?\s*-{0,}/im
const FORWARD_SUBJECT = /^\s*(fwd?|fw|doorst|wg|tr)\s*:/i

/**
 * A message's own words: no quoted history (it is kept with the message it came
 * from), no long runs of blank lines. A forwarded mail keeps what it forwards:
 * that is its content, and it isn't in the mailbox anywhere else.
 */
export function messageText(message: Pick<MailThreadMessage, "text" | "html">, subject = "") {
  let text = (message.text?.trim() || htmlToText(message.html ?? "")).replace(/\r/g, "")
  const forwarded = FORWARD_SUBJECT.test(subject) || FORWARD_MARK.test(text)
  if (!forwarded)
    for (const pattern of QUOTE_START) {
      const match = pattern.exec(text)
      if (match && match.index > 0) text = text.slice(0, match.index)
    }
  return text
    // Leftovers of HTML mail: conditional comments for Outlook, invisible spacers.
    .replace(/<!--[\s\S]*?-->|<!\[endif\]-->|<!--\[if[^\]]*\]>/g, "")
    .replace(/[\u00a0\u200b-\u200d\u2060\ufeff\u034f]/g, " ")
    // A tracking link says nothing but where it goes.
    .replace(/<?(https?:\/\/[^\s<>"]+)>?/g, (_, url: string) => (url.length > 80 ? `${url.slice(0, url.indexOf("/", 8) + 1 || 40)}…` : url))
    .split("\n")
    // Quoted lines: dropped from a reply, unquoted in a forward.
    .flatMap((line) => (!line.startsWith(">") ? [line] : forwarded ? [line.replace(/^(>\s?)+/, "")] : []))
    .join("\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

type Pending = {
  id: string
  account_id: string
  provider_message_id: string
  thread_id: string | null
  subject: string
  snippet: string
  from_name: string | null
  from_email: string | null
  to_addresses: { name?: string | null; email?: string }[]
  received_at: Date
}

const person = (name: string | null | undefined, email: string | null | undefined) =>
  name && email ? `${name} <${email}>` : (name ?? email ?? "")

function compose(message: Pending, body: string) {
  const to = (message.to_addresses ?? []).map((address) => person(address.name, address.email)).filter(Boolean)
  return [
    `Subject: ${message.subject || "(no subject)"}`,
    `From: ${person(message.from_name, message.from_email)}`,
    to.length ? `To: ${to.slice(0, 10).join(", ")}` : "",
    `Date: ${message.received_at.toISOString().slice(0, 16).replace("T", " ")} UTC`,
    "",
    body || message.snippet,
  ]
    .filter((line, index) => line !== "" || index === 4)
    .join("\n")
    .slice(0, MAX_CONTENT)
}

/** Runs `work` over `items`, at most `limit` at a time. */
async function inParallel<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>) {
  const results: R[] = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++
        results[index] = await work(items[index]!)
      }
    })
  )
  return results
}

/**
 * Reads one batch of a mailbox's not yet kept messages, newest first, and keeps
 * their text with its embedding. Conversations are read whole, so a thread's
 * messages come in together. Call again until done.
 */
export async function indexRound(holderId: string): Promise<EviIndexRound> {
  const db = getDb()
  const family = await familyOf(holderId)
  const holder = family.find((member) => member.id === holderId)
  if (!holder || !holder.eviIndex || holder.status !== "active") return { done: true, rateLimited: false, indexed: 0 }
  const byId = new Map(family.map((member) => [member.id, member]))
  const pending = await db.$queryRaw<Pending[]>`
    select m.id, m.account_id, m.provider_message_id, m.thread_id, m.subject, m.snippet,
           m.from_name, m.from_email, m.to_addresses, m.received_at
    from mail_messages m
    left join mail_texts t on t.message_id = m.id
    where m.account_id = any(${[...byId.keys()]})
      and t.message_id is null
      and m.folder not in ('spam', 'trash')
    order by m.received_at desc
    limit ${ROUND_MESSAGES}`
  if (pending.length === 0) return { done: true, rateLimited: false, indexed: 0 }

  // The conversations of the newest pending messages; messages without one get their preview.
  const threads = [...new Set(pending.flatMap((message) => (message.thread_id ? [`${message.account_id}\u0000${message.thread_id}`] : [])))].slice(
    0,
    ROUND_THREADS
  )
  let rateLimited = false
  const read = await inParallel(threads, PARALLEL_READS, async (key) => {
    const [accountId, threadId] = key.split("\u0000") as [string, string]
    try {
      const { messages } = await readConversation({ account: byId.get(accountId)!, threadId }, { includeHidden: true })
      return { key, messages }
    } catch (error) {
      if (isRateLimited(error)) rateLimited = true
      else if (error instanceof ReauthRequiredError) throw error
      // Gone at the provider: its preview stands in, so it isn't asked for again and again.
      else return { key, messages: [] as MailThreadMessage[] }
      return { key, messages: null }
    }
  })
  const bodies = new Map<string, string>()
  const readThreads = new Set<string>()
  for (const result of read) {
    if (!result.messages) continue
    readThreads.add(result.key)
    for (const message of result.messages) bodies.set(message.id, messageText(message, message.subject))
  }
  const ready = pending.filter((message) =>
    message.thread_id ? readThreads.has(`${message.account_id}\u0000${message.thread_id}`) : true
  )
  if (ready.length === 0) return { done: false, rateLimited, indexed: 0 }

  const contents = ready.map((message) => compose(message, bodies.get(message.provider_message_id) ?? ""))
  // Reading a mailbox counts towards the allowance of whoever connected it first.
  const payer = await db.mailConnection.findFirst({
    where: { accountId: { in: family.map((member) => member.id) } },
    orderBy: { createdAt: "asc" },
    select: { userId: true },
  })
  const vectors = await embed(
    contents.map((content) => content.slice(0, MAX_EMBEDDED)),
    payer ? { userId: payer.userId, feature: "evi" } : null
  )
  await db.$executeRaw`
    insert into mail_texts (message_id, account_id, content, embedding)
    select * from unnest(
      ${ready.map((message) => message.id)}::text[],
      ${ready.map((message) => message.account_id)}::text[],
      ${contents}::text[],
      ${vectors.map(vectorLiteral)}::halfvec(1024)[]
    )
    on conflict (message_id) do nothing`
  return { done: pending.length < ROUND_MESSAGES && ready.length === pending.length, rateLimited, indexed: ready.length }
}

