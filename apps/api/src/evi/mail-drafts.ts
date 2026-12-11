import { randomUUID } from "node:crypto"
import { getDb } from "@even/db"
import { visibleAccounts, withoutSplits, type MailViewer } from "../mail/accounts-server"

/**
 * A mail Evi wrote for the person to send. Evi never sends: the conversation
 * shows it as a card the person can change and send (through Even mailen's own
 * send route), or finish in Even mailen. Kept with the answer that made it.
 */
export type EviDraft = {
  id: string
  accountId: string
  /** The address it goes out from. */
  from: string
  to: { name: string | null; email: string }[]
  cc: { name: string | null; email: string }[]
  subject: string
  body: string
  /** A reply in an existing conversation, to the mail Evi found. */
  reply?: { messageId: string; providerMessageId: string; threadId: string }
  status: "draft" | "sent"
  sentAt?: string
}

/** A mailbox a draft can go out from, and whether it adds a signature (which then signs the mail). */
export type EviSender = { accountId: string; email: string; signsNew: boolean; signsReply: boolean }

export async function sendingAccounts(viewer: MailViewer): Promise<EviSender[]> {
  const accounts = withoutSplits(await visibleAccounts(viewer, { active: true }))
  const connections = await getDb().mailConnection.findMany({
    where: { userId: viewer.userId, organizationId: viewer.organizationId, accountId: { in: accounts.map((account) => account.id) } },
    select: { accountId: true, signatureNewId: true, signatureReplyId: true },
  })
  const byAccount = new Map(connections.map((connection) => [connection.accountId, connection]))
  return accounts.map((account) => ({
    accountId: account.id,
    email: account.email,
    signsNew: Boolean(byAccount.get(account.id)?.signatureNewId),
    signsReply: Boolean(byAccount.get(account.id)?.signatureReplyId),
  }))
}

/** Who signs: the mailbox's signature, or the mail itself. Told to the model per mailbox. */
export function signingNote(senders: EviSender[]) {
  const signed = senders.filter((sender) => sender.signsNew || sender.signsReply)
  if (signed.length === 0) return "Sign a mail with their name; you write it for them, so never sign it as Evi."
  const list = signed
    .map((sender) => `${sender.email} (${sender.signsNew && sender.signsReply ? "new mail and replies" : sender.signsNew ? "new mail" : "replies"})`)
    .join(", ")
  return `These mailboxes add the user's signature under the mail by themselves: ${list}. From those, end the body with the last sentence of the message: no closing like "Groet," or "Kind regards," and no name, because the signature follows. Otherwise sign with their name, never as Evi.`
}

export const DRAFT_TOOL = {
  type: "function",
  function: {
    name: "draft_mail",
    description:
      "Write a mail for the user to send. It is shown to them as a card with a send button; nothing is sent until they press it. Use it whenever they ask you to write, send or answer a mail. To answer a mail you found, pass its id as reply_to.",
    parameters: {
      type: "object",
      properties: {
        to: { type: "array", items: { type: "string" }, description: "Addresses, as name@example.com or Name <name@example.com>. Empty for a reply to the sender." },
        cc: { type: "array", items: { type: "string" } },
        subject: { type: "string", description: "Leave out for a reply: it keeps the conversation's subject." },
        body: { type: "string", description: "The full mail text in plain text, starting with a greeting. Sign off only as the instructions about signatures say. No Markdown." },
        from: { type: "string", description: "The user's own address to send from, when they have several. Leave out to use the usual one." },
        reply_to: { type: "string", description: "The id of a mail from search_mail or read_mail, to answer it." },
      },
      required: ["body"],
    },
  },
} as const

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/

function parseAddress(raw: unknown): { name: string | null; email: string } | null {
  if (typeof raw !== "string") return null
  const text = raw.trim()
  const angled = /^(.*)<([^>]+)>$/.exec(text)
  const email = (angled ? angled[2]! : text).trim().toLowerCase()
  if (!EMAIL.test(email) || email.length > 320) return null
  const name = angled?.[1]?.trim().replace(/^"|"$/g, "") || null
  return { name: name?.slice(0, 200) ?? null, email }
}

const addresses = (value: unknown) =>
  (Array.isArray(value) ? value : []).map(parseAddress).filter((item) => item !== null).slice(0, 50)

/** Makes the draft the model asked for, or says what is missing. */
export async function makeDraft(
  rawArgs: string,
  senders: EviSender[]
): Promise<{ draft: EviDraft } | { error: string }> {
  let args: Record<string, unknown>
  try {
    args = JSON.parse(rawArgs || "{}") as Record<string, unknown>
  } catch {
    return { error: "The arguments were not valid JSON." }
  }
  const body = typeof args.body === "string" ? args.body.trim().slice(0, 20_000) : ""
  if (!body) return { error: "A mail needs a body." }
  let to = addresses(args.to)
  const cc = addresses(args.cc)
  let subject = typeof args.subject === "string" ? args.subject.trim().slice(0, 300) : ""
  let reply: EviDraft["reply"]
  let account = senders.find((sender) => sender.email.toLowerCase() === String(args.from ?? "").trim().toLowerCase())

  if (typeof args.reply_to === "string" && args.reply_to.trim()) {
    const message = await getDb().mailMessage.findFirst({
      where: { id: args.reply_to.trim(), accountId: { in: senders.map((sender) => sender.accountId) } },
      select: { id: true, accountId: true, providerMessageId: true, threadId: true, subject: true, fromName: true, fromEmail: true },
    })
    if (!message?.threadId) return { error: "No mail with that id to reply to." }
    reply = { messageId: message.id, providerMessageId: message.providerMessageId, threadId: message.threadId }
    account = senders.find((sender) => sender.accountId === message.accountId)
    if (!subject) subject = /^re:/i.test(message.subject) ? message.subject : `Re: ${message.subject}`
    if (to.length === 0 && message.fromEmail) to = [{ name: message.fromName, email: message.fromEmail.toLowerCase() }]
  }
  account ??= senders[0]
  if (!account) return { error: "The user has no mailbox to send from." }
  if (to.length === 0) return { error: "Who should it go to? Ask the user for an address, or find it in their mail." }
  return {
    draft: {
      id: randomUUID(),
      accountId: account.accountId,
      from: account.email,
      to,
      cc,
      subject,
      body,
      ...(reply ? { reply } : {}),
      status: "draft",
    },
  }
}

/** What the person changed and that it went out, kept so the card shows it as sent. */
export async function markDraftSent(
  userId: string,
  chatId: string,
  draftId: string,
  sent: Pick<EviDraft, "accountId" | "from" | "to" | "cc" | "subject" | "body">
) {
  const db = getDb()
  const chat = await db.eviChat.findUnique({ where: { id: chatId }, select: { userId: true } })
  if (!chat || chat.userId !== userId) return false
  const messages = await db.eviMessage.findMany({ where: { chatId, role: "assistant" }, select: { id: true, drafts: true } })
  for (const message of messages) {
    const drafts = Array.isArray(message.drafts) ? (message.drafts as EviDraft[]) : []
    if (!drafts.some((draft) => draft.id === draftId)) continue
    const next = drafts.map((draft) =>
      draft.id === draftId ? { ...draft, ...sent, status: "sent" as const, sentAt: new Date().toISOString() } : draft
    )
    await db.eviMessage.update({ where: { id: message.id }, data: { drafts: next } })
    return true
  }
  return false
}
