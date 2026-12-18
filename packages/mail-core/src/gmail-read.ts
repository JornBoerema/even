import { parseListUnsubscribe } from "./unsubscribe"
import { GMAIL_API, parseAddress } from "./gmail-sync"
import { getJson, SLOW_READ_TIMEOUT_MS } from "./http"
import { isInlineImage, type GmailPart } from "./gmail-parts"
import { ProviderError } from "./provider"
import { inviteFromIcs, isCalendarFile, type MailInvite } from "./mail-invite"
import type { MailAddress, MailAttachmentInfo, MailInlineImage, MailThreadMessage } from "./types"

const HIDDEN_LABELS = ["DRAFT", "SPAM", "TRASH"]

type Header = { name?: string; value?: string }

type Part = GmailPart

export type GmailFullMessage = {
  id: string
  threadId?: string
  labelIds?: string[]
  internalDate?: string
  payload?: Part
}

type GmailThread = { messages?: GmailFullMessage[] }

export type Content = {
  html: string | null
  text: string | null
  attachments: MailAttachmentInfo[]
  inline: MailInlineImage[]
}

export const emptyContent = (): Content => ({ html: null, text: null, attachments: [], inline: [] })

export const headerOf = (headers: Header[] | undefined, name: string) =>
  headers?.find((item) => item.name?.toLowerCase() === name)?.value

const decode = (data: string) => Buffer.from(data, "base64url").toString("utf8")

/** Splits on the commas between addresses, not those inside "Last, First". */
function splitAddresses(value: string) {
  const items: string[] = []
  let current = ""
  let quoted = false
  let bracketed = false
  for (const char of value) {
    if (char === '"') quoted = !quoted
    else if (char === "<") bracketed = true
    else if (char === ">") bracketed = false
    if (char === "," && !quoted && !bracketed) {
      items.push(current)
      current = ""
    } else current += char
  }
  items.push(current)
  return items
}

function toAddress(value: string | undefined): MailAddress | null {
  const { name, email } = parseAddress(value)
  return email ? { name, email } : null
}

export const toAddresses = (value: string | undefined): MailAddress[] =>
  value ? splitAddresses(value).flatMap((item) => toAddress(item) ?? []) : []

export function collect(part: Part, content: Content) {
  if (part.filename) {
    const id = part.body?.attachmentId ?? ""
    const size = part.body?.size ?? 0
    const contentType = part.mimeType ?? "application/octet-stream"
    if (!isInlineImage(part)) content.attachments.push({ id, name: part.filename, size, contentType })
    else if (id) {
      const contentId = (headerOf(part.headers, "content-id") ?? "").replace(/^<|>$/g, "")
      content.inline.push({ id, contentId, size, contentType })
    }
  } else if (part.body?.data && part.mimeType === "text/html") {
    content.html ??= decode(part.body.data)
  } else if (part.body?.data && part.mimeType === "text/plain") {
    content.text ??= decode(part.body.data)
  }
  for (const child of part.parts ?? []) collect(child, content)
}

export async function readGmailThread(
  accessToken: string,
  threadId: string,
  options?: { includeHidden?: boolean }
): Promise<MailThreadMessage[]> {
  const hidden = options?.includeHidden ? ["DRAFT"] : HIDDEN_LABELS
  const thread = await getJson<GmailThread>(
    `${GMAIL_API}/threads/${encodeURIComponent(threadId)}?format=full`,
    accessToken
  )
  const messages = (thread.messages ?? []).filter(
    (message) => !message.labelIds?.some((label) => hidden.includes(label))
  )
  if (messages.length === 0) throw new ProviderError("Gmail thread is empty", { status: 404 })

  return messages
    .map((message) => {
      const content = emptyContent()
      if (message.payload) collect(message.payload, content)
      const headers = message.payload?.headers
      return {
        id: message.id,
        subject: headerOf(headers, "subject") ?? "",
        from: toAddress(headerOf(headers, "from")),
        replyTo: toAddresses(headerOf(headers, "reply-to")),
        to: toAddresses(headerOf(headers, "to")),
        cc: toAddresses(headerOf(headers, "cc")),
        receivedAt: new Date(Number(message.internalDate ?? 0)).toISOString(),
        unsubscribe: parseListUnsubscribe(headerOf(headers, "list-unsubscribe"), headerOf(headers, "list-unsubscribe-post")),
        invite: calendarPart(message.payload) !== null,
        ...content,
      }
    })
    .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt))
}

export async function readGmailAttachment(
  accessToken: string,
  { messageId, attachmentId }: { messageId: string; attachmentId: string }
) {
  const attachment = await getJson<{ data?: string }>(
    `${GMAIL_API}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
    accessToken,
    undefined,
    SLOW_READ_TIMEOUT_MS
  )
  if (!attachment.data) throw new ProviderError("Gmail attachment is empty")
  return new Uint8Array(Buffer.from(attachment.data, "base64url"))
}

/** The invitation's iCalendar part: the inline text/calendar one first, else an .ics file. */
function calendarPart(part: Part | undefined): Part | null {
  if (!part) return null
  const all: Part[] = []
  const walk = (current: Part) => {
    if (isCalendarFile(current.mimeType, current.filename)) all.push(current)
    for (const child of current.parts ?? []) walk(child)
  }
  walk(part)
  return all.find((candidate) => /^text\/calendar/i.test(candidate.mimeType ?? "")) ?? all[0] ?? null
}

export async function readGmailInvite(accessToken: string, messageId: string, timeZone: string): Promise<MailInvite | null> {
  const message = await getJson<GmailFullMessage>(
    `${GMAIL_API}/messages/${encodeURIComponent(messageId)}?format=full`,
    accessToken
  )
  const part = calendarPart(message.payload)
  if (!part) return null
  const ics = part.body?.data
    ? decode(part.body.data)
    : part.body?.attachmentId
      ? new TextDecoder().decode(await readGmailAttachment(accessToken, { messageId, attachmentId: part.body.attachmentId }))
      : null
  return ics ? inviteFromIcs(ics, timeZone) : null
}
