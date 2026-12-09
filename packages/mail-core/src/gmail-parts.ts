/** The MIME tree of a Gmail message, and what in it counts as an attachment. */

type Header = { name?: string; value?: string }

export type GmailPart = {
  mimeType?: string
  filename?: string
  headers?: Header[]
  body?: { data?: string; size?: number; attachmentId?: string }
  parts?: GmailPart[]
}

const header = (headers: Header[] | undefined, name: string) =>
  headers?.find((item) => item.name?.toLowerCase() === name)?.value

/** Inline images belong to the body, so they are not listed as attachments. */
export function isInlineImage(part: GmailPart) {
  const disposition = header(part.headers, "content-disposition") ?? ""
  return (
    Boolean(header(part.headers, "content-id")) &&
    Boolean(part.mimeType?.startsWith("image/")) &&
    !disposition.toLowerCase().startsWith("attachment")
  )
}

/** A file the reader lists, so the paperclip in the list means the same thing. */
export function hasFileAttachments(part: GmailPart | undefined): boolean {
  if (!part) return false
  if (part.filename && !isInlineImage(part)) return true
  return (part.parts ?? []).some(hasFileAttachments)
}

/**
 * The parts' names and types without their contents, for `format=full`: enough to
 * tell attachments from inline images. Gmail nests a few levels at most
 * (mixed › related › alternative).
 */
const PART = "mimeType,filename,headers"
const nested = (depth: number): string =>
  depth === 0 ? PART : `${PART},parts(${nested(depth - 1)})`
export const PAYLOAD_FIELDS = `payload(${nested(5)})`
const MESSAGE_FIELDS = `id,threadId,labelIds,snippet,internalDate,${PAYLOAD_FIELDS}`

/** One message for the list: headers and the parts' outline, no bodies. */
export const MESSAGE_PARAMS = `format=full&fields=${encodeURIComponent(MESSAGE_FIELDS)}`

/** A thread for the list, the same way. */
export const THREAD_PARAMS = `format=full&fields=${encodeURIComponent(`id,messages(${MESSAGE_FIELDS})`)}`
