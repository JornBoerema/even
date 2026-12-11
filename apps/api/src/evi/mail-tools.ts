import { getDb, Prisma } from "@even/db"
import { embed, vectorLiteral } from "../lib/embed"
import type { MailThreadMessage } from "@even/mail-core/types"
import { visibleAccounts, type MailViewer } from "../mail/accounts-server"
import { readThread } from "../mail/threads-server"

/** A mail Evi found or read, as it is shown under the answer and opened in Even mailen. */
export type EviSource = {
  n: number
  messageId: string
  accountId: string
  subject: string
  from: string
  date: string
}

const MAX_HITS = 8
const EXCERPT = 1_200
const MAX_READ = 12_000
/** Reciprocal rank fusion: how much a first place counts against a tenth. */
const RRF_K = 50

/** The mailboxes in the viewer's list that Evi may read. */
export async function readableAccountIds(viewer: MailViewer) {
  const accounts = await visibleAccounts(viewer)
  return accounts.filter((account) => account.eviIndex).map((account) => account.id)
}

export const MAIL_TOOLS = [
  {
    type: "function",
    function: {
      name: "search_mail",
      description:
        "Search the user's email (subject, sender, recipients and full text) by meaning and by words. Returns the best matches, newest first among equals, each with an id, number, date, sender, subject and the start of its text. Use filters for who and when; use query for what it is about. Search again with other words when nothing fits.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "What the mail is about, in a few words, in the language the mail is likely written in. Leave out to list by the filters alone.",
          },
          from: { type: "string", description: "Part of the sender's name or address." },
          after: { type: "string", description: "Only mail received on or after this day, YYYY-MM-DD." },
          before: { type: "string", description: "Only mail received before this day, YYYY-MM-DD." },
          folder: { type: "string", enum: ["inbox", "sent", "archive"], description: "Only this folder; sent is what the user sent." },
          limit: { type: "integer", minimum: 1, maximum: MAX_HITS },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_mail",
      description: "The whole text of one mail found by search_mail, by its id. Use it when the start of the text isn't enough.",
      parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    },
  },
] as const

type Row = {
  id: string
  account_id: string
  subject: string
  from_name: string | null
  from_email: string | null
  received_at: Date
  folder: string
  content: string
}

const day = (value: unknown) => (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null)
const text = (value: unknown, max = 200) => (typeof value === "string" ? value.trim().slice(0, max) : "")

/** Numbers each mail once per answer, so the answer can point at it as [n]. */
export class SourceList {
  readonly items: EviSource[]
  /** Starts from the previous answer's mails, so a follow-up can point at them by the same number. */
  constructor(earlier: EviSource[] = []) {
    this.items = [...earlier]
  }
  add(row: Row) {
    const known = this.items.find((item) => item.messageId === row.id)
    if (known) return known.n
    const n = Math.max(0, ...this.items.map((item) => item.n)) + 1
    this.items.push({
      n,
      messageId: row.id,
      accountId: row.account_id,
      subject: row.subject || "(no subject)",
      from: row.from_name || row.from_email || "",
      date: row.received_at.toISOString(),
    })
    return n
  }
}

function describe(row: Row, n: number, excerpt: number) {
  const sender = row.from_name && row.from_email ? `${row.from_name} <${row.from_email}>` : (row.from_name ?? row.from_email ?? "")
  // The stored text starts with its own header; the body is what follows the first blank line.
  const body = row.content.slice(row.content.indexOf("\n\n") + 2)
  return [
    `[${n}] id: ${row.id}`,
    `Date: ${row.received_at.toISOString().slice(0, 16).replace("T", " ")} UTC · Folder: ${row.folder}`,
    `From: ${sender}`,
    `Subject: ${row.subject}`,
    body.length > excerpt ? `${body.slice(0, excerpt)}…` : body,
  ].join("\n")
}

/** Matches by meaning and by words merged into one ranking, within the filters. */
async function search(userId: string, accountIds: string[], args: Record<string, unknown>) {
  const query = text(args.query)
  const from = text(args.from, 100)
  const after = day(args.after)
  const before = day(args.before)
  const folder = ["inbox", "sent", "archive"].includes(String(args.folder)) ? String(args.folder) : null
  const limit = Math.min(MAX_HITS, Math.max(1, Number(args.limit) || 6))
  const filters = Prisma.sql`
    t.account_id = any(${accountIds})
    and m.folder::text not in ('spam', 'trash')
    ${from ? Prisma.sql`and (m.from_name ilike ${`%${from}%`} or m.from_email ilike ${`%${from}%`})` : Prisma.empty}
    ${after ? Prisma.sql`and m.received_at >= ${after}` : Prisma.empty}
    ${before ? Prisma.sql`and m.received_at < ${before}` : Prisma.empty}
    ${folder ? Prisma.sql`and m.folder::text = ${folder}` : Prisma.empty}`
  const columns = Prisma.sql`m.id, t.account_id, m.subject, m.from_name, m.from_email, m.received_at, m.folder::text as folder, t.content`
  const db = getDb()
  if (!query)
    return db.$queryRaw<Row[]>`
      select ${columns} from mail_texts t join mail_messages m on m.id = t.message_id
      where ${filters} order by m.received_at desc limit ${limit}`
  const [vector] = await embed([query], { userId, feature: "evi" }, 10_000)
  return db.$queryRaw<Row[]>`
    with found as (
      select m.id, t.embedding <=> ${vectorLiteral(vector!)}::halfvec(1024) as distance,
             ts_rank_cd(t.tsv, websearch_to_tsquery('simple', ${query})) as words
      from mail_texts t join mail_messages m on m.id = t.message_id
      where ${filters}
    ),
    by_meaning as (select id, row_number() over (order by distance) as place from found order by distance limit 40),
    by_words as (select id, row_number() over (order by words desc) as place from found where words > 0 order by words desc limit 40),
    ranked as (
      select id, sum(1.0 / (${RRF_K} + place)) as score
      from (select * from by_meaning union all select * from by_words) both_lists
      group by id order by score desc limit ${limit}
    )
    select ${columns} from ranked r
    join mail_messages m on m.id = r.id join mail_texts t on t.message_id = r.id
    order by r.score desc, m.received_at desc`
}

/** Runs one of Evi's mail tools; what comes back is text for the model. */
export async function runMailTool(
  name: string,
  rawArgs: string,
  context: { userId: string; accountIds: string[]; sources: SourceList }
): Promise<string> {
  let args: Record<string, unknown> = {}
  try {
    args = JSON.parse(rawArgs || "{}") as Record<string, unknown>
  } catch {
    return "The arguments were not valid JSON."
  }
  if (name === "search_mail") {
    const rows = await search(context.userId, context.accountIds, args)
    if (rows.length === 0) return "No mail matches. Try other words, fewer filters or a wider period."
    return rows.map((row) => describe(row, context.sources.add(row), EXCERPT)).join("\n\n---\n\n")
  }
  if (name === "read_mail") {
    const id = text(args.id, 200)
    const [row] = await getDb().$queryRaw<Row[]>`
      select m.id, t.account_id, m.subject, m.from_name, m.from_email, m.received_at, m.folder::text as folder, t.content
      from mail_texts t join mail_messages m on m.id = t.message_id
      where t.message_id = ${id} and t.account_id = any(${context.accountIds})`
    if (!row) return "No mail with that id."
    return describe(row, context.sources.add(row), MAX_READ)
  }
  return `There is no tool named ${name}.`
}

/** A mail as the source dialog shows it: from the text Evi keeps, so it opens at once. */
export type EviMailPreview = {
  messageId: string
  accountId: string
  subject: string
  fromName: string | null
  fromEmail: string | null
  to: string | null
  date: string
  body: string
}

/** One mail Evi may read, for the preview; null when it is not (or no longer) there. */
export async function readMailPreview(viewer: MailViewer, messageId: string): Promise<EviMailPreview | null> {
  const accountIds = await readableAccountIds(viewer)
  if (accountIds.length === 0) return null
  const [row] = await getDb().$queryRaw<Row[]>`
    select m.id, t.account_id, m.subject, m.from_name, m.from_email, m.received_at, m.folder::text as folder, t.content
    from mail_texts t join mail_messages m on m.id = t.message_id
    where t.message_id = ${messageId} and t.account_id = any(${accountIds})`
  if (!row) return null
  // The stored text starts with its own header; the body is what follows the first blank line.
  const split = row.content.indexOf("\n\n")
  const header = split >= 0 ? row.content.slice(0, split) : ""
  const to = /^To: (.*)$/m.exec(header)?.[1] ?? null
  return {
    messageId: row.id,
    accountId: row.account_id,
    subject: row.subject || "",
    fromName: row.from_name,
    fromEmail: row.from_email,
    to,
    date: row.received_at.toISOString(),
    body: split >= 0 ? row.content.slice(split + 2) : row.content,
  }
}

/**
 * The mail itself, as the provider has it (HTML, inline images): read live,
 * like opening it in Even mailen. Only for mail Evi may read.
 */
export async function readMailMessage(viewer: MailViewer, messageId: string): Promise<MailThreadMessage | null> {
  const accountIds = await readableAccountIds(viewer)
  const row = await getDb().mailMessage.findFirst({
    where: { id: messageId, accountId: { in: accountIds } },
    select: { providerMessageId: true },
  })
  if (!row) return null
  const { messages } = await readThread(viewer, messageId)
  return messages.find((message) => message.id === row.providerMessageId) ?? null
}
