import { parseListUnsubscribe } from "./unsubscribe"
import { getJson, SLOW_READ_TIMEOUT_MS } from "./http"
import { GRAPH_BASE, OWN_BOX, type GraphBox } from "./outlook-sync"
import { ProviderError } from "./provider"
import type { MailAddress, MailThreadMessage } from "./types"
import {
  inviteFromIcs,
  inviteFromMeetingMessage,
  isCalendarFile,
  isMeetingMessage,
  type GraphMeetingMessage,
  type MailInvite,
} from "./mail-invite"

const SELECT =
  "id,subject,from,replyTo,toRecipients,ccRecipients,receivedDateTime,body,isDraft,parentFolderId,internetMessageHeaders"
const EXPAND =
  "attachments($select=id,name,size,contentType,isInline,microsoft.graph.fileAttachment/contentId)"
const ID_HEADER = { Prefer: 'IdType="ImmutableId"' }
/** A conversation longer than this is cut off rather than risking the function limit. */
const MAX_PAGES = 4

type Recipient = { emailAddress?: { name?: string | null; address?: string | null } }

type GraphMessage = {
  id: string
  /** Set for derived types, such as a meeting request ("#microsoft.graph.eventMessageRequest"). */
  "@odata.type"?: string
  subject?: string | null
  from?: Recipient | null
  replyTo?: Recipient[]
  toRecipients?: Recipient[]
  ccRecipients?: Recipient[]
  receivedDateTime?: string
  body?: { contentType?: string; content?: string } | null
  isDraft?: boolean
  parentFolderId?: string
  /** Only the headers a message arrived with; sent and draft mail has none. */
  internetMessageHeaders?: { name?: string; value?: string }[]
  attachments?: {
    id: string
    name?: string
    size?: number
    contentType?: string
    isInline?: boolean
    contentId?: string | null
  }[]
}

type MessagesResponse = { value?: GraphMessage[]; "@odata.nextLink"?: string }

function toAddress(recipient: Recipient | null | undefined): MailAddress | null {
  const email = recipient?.emailAddress?.address
  return email ? { name: recipient?.emailAddress?.name || null, email } : null
}

const toAddresses = (recipients: Recipient[] | undefined) =>
  (recipients ?? []).flatMap((recipient) => toAddress(recipient) ?? [])

const header = (message: GraphMessage, name: string) =>
  message.internetMessageHeaders?.find((item) => item.name?.toLowerCase() === name)?.value

function toMessage(message: GraphMessage): MailThreadMessage {
  const isHtml = message.body?.contentType?.toLowerCase() === "html"
  const content = message.body?.content || null
  return {
    id: message.id,
    subject: message.subject ?? "",
    from: toAddress(message.from),
    replyTo: toAddresses(message.replyTo),
    to: toAddresses(message.toRecipients),
    cc: toAddresses(message.ccRecipients),
    receivedAt: new Date(message.receivedDateTime as string).toISOString(),
    unsubscribe: parseListUnsubscribe(header(message, "list-unsubscribe"), header(message, "list-unsubscribe-post")),
    invite:
      isMeetingMessage(message) ||
      (message.attachments ?? []).some((attachment) => isCalendarFile(attachment.contentType, attachment.name)),
    html: isHtml ? content : null,
    text: isHtml ? null : content,
    attachments: (message.attachments ?? [])
      .filter((attachment) => !attachment.isInline)
      .map((attachment) => ({
        id: attachment.id,
        name: attachment.name ?? "",
        size: attachment.size ?? 0,
        contentType: attachment.contentType ?? "application/octet-stream",
      })),
    inline: (message.attachments ?? []).flatMap((attachment) =>
      attachment.isInline && attachment.contentId
        ? [
            {
              id: attachment.id,
              contentId: attachment.contentId.replace(/^<|>$/g, ""),
              size: attachment.size ?? 0,
              contentType: attachment.contentType ?? "application/octet-stream",
            },
          ]
        : []
    ),
  }
}

async function hiddenFolderIds(accessToken: string, box: GraphBox) {
  const folders = await Promise.all(
    ["deleteditems", "junkemail"].map((name) =>
      getJson<{ id: string }>(`${box.root}/mailFolders/${name}?$select=id`, accessToken)
    )
  )
  return new Set(folders.map((folder) => folder.id))
}

export async function readOutlookThread(
  accessToken: string,
  threadId: string,
  options?: { includeHidden?: boolean },
  box: GraphBox = OWN_BOX
): Promise<MailThreadMessage[]> {
  // Graph refuses $orderby combined with this filter, so sorting happens below.
  const filter = encodeURIComponent(`conversationId eq '${threadId.replaceAll("'", "''")}'`)
  let url: string | undefined =
    `${box.root}/messages?$filter=${filter}&$select=${SELECT}&$expand=${encodeURIComponent(EXPAND)}&$top=50`

  const hidden = options?.includeHidden ? new Set<string>() : await hiddenFolderIds(accessToken, box)
  const found: GraphMessage[] = []
  for (let page = 0; url && page < MAX_PAGES; page++) {
    if (!url.startsWith(`${GRAPH_BASE}/`)) throw new ProviderError("Unexpected Graph next link")
    const response: MessagesResponse = await getJson(url, accessToken, ID_HEADER)
    found.push(...(response.value ?? []))
    url = response["@odata.nextLink"]
  }

  const visible = found.filter(
    (message) =>
      !message.isDraft && message.receivedDateTime && !hidden.has(message.parentFolderId ?? "")
  )
  if (visible.length === 0) throw new ProviderError("Graph conversation is empty", { status: 404 })
  return visible.map(toMessage).sort((a, b) => a.receivedAt.localeCompare(b.receivedAt))
}

export async function readOutlookAttachment(
  accessToken: string,
  { messageId, attachmentId }: { messageId: string; attachmentId: string },
  box: GraphBox = OWN_BOX
) {
  const attachment = await getJson<{ contentBytes?: string }>(
    `${box.root}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
    accessToken,
    ID_HEADER,
    SLOW_READ_TIMEOUT_MS
  )
  // Attached emails and calendar items have no file content to hand over.
  if (!attachment.contentBytes) throw new ProviderError("Graph attachment has no file content")
  return new Uint8Array(Buffer.from(attachment.contentBytes, "base64"))
}

/**
 * Exchange turns an invitation into a meeting request, whose own fields say when
 * and where; one it left as mail still has its .ics file.
 */
export async function readOutlookInvite(
  accessToken: string,
  messageId: string,
  timeZone: string,
  box: GraphBox = OWN_BOX
): Promise<MailInvite | null> {
  const message = await getJson<GraphMeetingMessage & Pick<GraphMessage, "attachments">>(
    `${box.root}/messages/${encodeURIComponent(messageId)}?$expand=${encodeURIComponent(EXPAND)}`,
    accessToken,
    { Prefer: 'IdType="ImmutableId", outlook.body-content-type="text"' }
  )
  if (isMeetingMessage(message) || message.meetingMessageType) return inviteFromMeetingMessage(message, timeZone)
  const file = (message.attachments ?? []).find((attachment) => isCalendarFile(attachment.contentType, attachment.name))
  if (!file) return null
  const bytes = await readOutlookAttachment(accessToken, { messageId, attachmentId: file.id }, box)
  return inviteFromIcs(new TextDecoder().decode(bytes), timeZone)
}
