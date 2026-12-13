import { Hono, type Context } from "hono"
import { z } from "zod"
import { getAuth } from "@even/auth/server"
import {
  isRateLimited,
  MissingScopeError,
  ProviderError,
  ReauthRequiredError,
  UnsupportedActionError,
} from "@even/mail-core/provider"
import {
  isMailFolder,
  isMailProvider,
  MAIL_THREAD_ACTIONS,
  MAX_ATTACHMENTS_BYTES,
  MAX_UPLOAD_BYTES,
  type ConnectErrorCode,
  MAIL_ACCOUNT_COLORS,
  MAX_SIGNATURE_LENGTH,
  MAX_SEARCH_LENGTH,
  UPLOAD_CHUNK_BYTES,
  INLINE_CONTENT_ID,
  isDraftWorthKeeping,
} from "@even/mail-core/types"
import { env } from "../env"
import { languageOf, msg } from "../i18n"
import { defer } from "../lib/defer"
import { report } from "../lib/report"
import { actOnSender, listSenders, senderConversations } from "./senders-server"
import { blockSender, decide, listRules, listScreened } from "./screener-server"
import {
  mailChannel,
  notifyMailChanged,
  realtimeEnabled,
  sealChannel,
} from "../lib/realtime"
import { every } from "hono/combine"
import { canUse, requireAppAccess } from "../lib/access"
import { activeOrganization } from "../lib/organization"
import { ensurePersonalOrganization } from "../todo/workspaces-server"
import { AiBudgetError, overAiBudget } from "../lib/ai"
import { overLimit, TooManyError } from "../lib/limit"
import {
  noStore,
  requireSession as signedIn,
  requireTrustedOrigin,
  type AppEnv,
} from "../lib/session"

/** Signed in, and let into Even mailen: it is invite-only for now. */
const requireSession = every(signedIn, requireAppAccess("mail"))

/** The signed-in user, in the organization the app shows: their mailboxes there. */
const viewerOf = async (c: Context<AppEnv>): Promise<MailViewer> => ({
  userId: c.get("session").user.id,
  organizationId: await activeOrganization(c),
})
import {
  ConnectExpiredError,
  connectReturn,
  createSplit,
  disconnectAccount,
  InvalidSplitError,
  SharedMailboxError,
  finishConnect,
  listAccounts,
  outlookAdminConsentUrl,
  MailAccountNotFoundError,
  type MailViewer,
  MailNotConfiguredError,
  MailSignatureNotFoundError,
  readInboxSummary,
  updateAccountSettings,
  startConnect,
} from "./accounts-server"
import {
  deleteDraft,
  listDrafts,
  readDraft,
  saveDraft,
  sendDraft,
} from "./drafts-server"
import {
  createSignature,
  deleteSignature,
  listSignatures,
  TooManySignaturesError,
  updateSignature,
} from "./signatures-server"
import { summaryFor, SummaryFailedError } from "./summary-server"
import { senderLogo, validDomain } from "./sender-logo-server"
import { repliesFor, RepliesFailedError } from "./replies-server"
import {
  MessageNotFoundError,
  translateMessage,
  TranslateFailedError,
} from "./translate-server"
import {
  changeShipment,
  listShipments,
  scanShipments,
  SHIPMENT_ACTIONS,
  shipmentForConversation,
} from "./shipments-server"
import {
  NothingToUnsubscribeError,
  unsubscribeFrom,
} from "./unsubscribe-server"
import {
  cancelScheduled,
  catchUp,
  listScheduled,
  listSnoozes,
  runJob,
  scheduleSend,
  sendScheduledNow,
  snooze,
  unsnooze,
} from "./later-server"
import { secretsMatch } from "@even/mail-core/secrets"
import { NAV_ITEMS } from "@even/mail-core/sidebar"
import type { Conversation } from "./threads-server"
import { eviIndexStatus, indexRound, setEviIndex } from "./evi-index-server"
import {
  streamMessage,
  WriteFailedError,
  WriteNotConfiguredError,
  type WriteRequest,
} from "./write-server"
import {
  invoicesEnabled,
  parcelsEnabled,
  pinsEnabled,
  readPreferences,
  replySuggestionsEnabled,
  savePreferences,
} from "./preferences-server"
import {
  invoiceForConversation,
  listInvoices,
  scanInvoices,
} from "./invoices-server"
import { listPins, pin } from "./pins-server"
import {
  FileTooLargeForMoneybirdError,
  moneybirdForConversation,
  NoAdministrationChosenError,
  sendToMoneybird,
} from "./moneybird-server"
import { connectionFailure } from "../connections/routes"
import {
  createTodoFromMail,
  TodoListGoneError,
  todoLists,
  todosForConversation,
} from "./todo-server"
import {
  RECOGNITION_KINDS,
  REPORT_REASONS,
  reportRecognition,
} from "./recognition-server"
import { startBackfill, syncAccount, syncMailbox } from "./sync-server"
import { getDb } from "@even/db"
import {
  forgetDevice,
  PUSH_ENVIRONMENTS,
  pushEnabled,
  registerDevice,
} from "./push-server"
import {
  createUpload,
  deleteUploads,
  dropOldUploads,
  loadAttachments,
  putChunk,
  storeAsUpload,
  UploadIncompleteError,
  UploadNotFoundError,
  UploadTooLargeError,
} from "./uploads-server"
import { dropIncompleteAttachments } from "../todo/attachments-server"
import {
  authorizeCron,
  authorizeGmailWebhook,
  ensureWatch,
  handleGmailNotification,
  handleOutlookNotifications,
  renewWatches,
} from "./webhooks-server"
import {
  actOnConversation,
  emptyTrash,
  ownedMessage,
  attachmentInConversation,
  forwardFromConversation,
  ownedConversation,
  readConversation,
  replyInConversation,
  quickSearch,
  suggestContacts,
  unreadSummary,
  searchMail,
  actOnThread,
  forwardThread,
  InvalidThreadCursorError,
  listThreads,
  MailMessageNotFoundError,
  readAttachment,
  readThread,
  replyToThread,
  sendMessage,
} from "./threads-server"

const address = z.object({
  name: z.string().max(200).nullable(),
  email: z.email().max(320),
})
const recipients = z.array(address).max(100)
const text = z.string().max(100_000)
const html = z.string().max(500_000).optional()
// Files are uploaded in chunks first; a message refers to them by id.
const attachments = z
  .array(
    z.object({
      uploadId: z.uuid(),
      name: z.string().min(1).max(255),
      contentType: z.string().max(200),
      size: z.number().int().min(0).max(MAX_ATTACHMENTS_BYTES),
    })
  )
  .max(20)
  .default([])
const inline = z
  .array(
    z.object({
      contentId: z.string().regex(INLINE_CONTENT_ID),
      name: z.string().min(1).max(255),
      contentType: z.string().regex(/^image\/[\w.+-]+$/),
      data: z.base64(),
    })
  )
  .max(50)
  .optional()
type Files = { attachments?: { size: number }[]; inline?: { data: string }[] }
/** Inline pictures travel in the request and stay small; files add up to Gmail's limit. */
const fitsUpload = (body: Files) =>
  (body.inline ?? []).reduce((sum, file) => sum + file.data.length, 0) * 0.75 <=
    MAX_UPLOAD_BYTES &&
  (body.attachments ?? []).reduce((sum, file) => sum + file.size, 0) <=
    MAX_ATTACHMENTS_BYTES
const signatureId = z.string().min(1).max(100).nullable().optional()
const accountBody = z
  .object({
    color: z.number().int().min(0).lt(MAIL_ACCOUNT_COLORS).optional(),
    signatureNewId: signatureId,
    signatureReplyId: signatureId,
    notify: z.boolean().optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined))
const signatureName = z.string().trim().min(1).max(100)
const signatureHtml = z.string().max(MAX_SIGNATURE_LENGTH)
const newSignatureBody = z.object({ name: signatureName, html: signatureHtml })
const signatureBody = z
  .object({ name: signatureName.optional(), html: signatureHtml.optional() })
  .refine((body) => body.name !== undefined || body.html !== undefined)
const actionBody = z.object({ action: z.enum(MAIL_THREAD_ACTIONS) })
const sendFields = z.object({
  to: recipients,
  cc: recipients,
  bcc: recipients,
  subject: z.string().max(900),
  text,
  html,
  attachments,
  inline,
})
const sendBody = sendFields.refine(fitsUpload)
const providerId = z.string().min(1).max(1000)
const draftBody = sendFields
  .extend({
    draftId: providerId.nullable(),
    attachmentsChanged: z.boolean(),
    reply: z
      .object({
        threadId: providerId,
        inReplyTo: z.string().max(2000).optional(),
        references: z.string().max(20_000).optional(),
      })
      .optional(),
  })
  .refine(fitsUpload)
const replyBody = z
  .object({
    messageId: z.string().min(1).max(1000),
    to: recipients.min(1),
    cc: recipients,
    text: text.min(1),
    html,
    attachments,
    inline,
  })
  .refine(fitsUpload)
const forwardBody = z
  .object({
    messageId: z.string().min(1).max(1000),
    to: recipients.min(1),
    cc: recipients,
    text,
    html,
    inline,
  })
  .refine(fitsUpload)
const attachmentBody = z.object({
  messageId: z.string().min(1).max(1000),
  attachmentId: z.string().min(1).max(4000),
})

async function readBody<T extends z.ZodType>(
  c: Context,
  schema: T
): Promise<z.output<T> | null> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null))
  return parsed.success ? parsed.data : null
}

function failure(c: Context, error: unknown) {
  if (error instanceof NoAdministrationChosenError)
    return c.json({ error: msg(c, "chooseAdministration") }, 400)
  if (error instanceof FileTooLargeForMoneybirdError)
    return c.json({ error: msg(c, "fileTooLargeForMoneybird") }, 413)
  const connection = connectionFailure(c, error)
  if (connection) return connection
  if (error instanceof MailAccountNotFoundError)
    return c.json({ error: msg(c, "mailAccountGone") }, 404)
  if (error instanceof TodoListGoneError)
    return c.json({ error: msg(c, "todoListGone") }, 404)
  if (error instanceof MailSignatureNotFoundError)
    return c.json({ error: msg(c, "mailSignatureGone") }, 404)
  if (error instanceof TooManySignaturesError)
    return c.json({ error: msg(c, "mailTooManySignatures") }, 409)
  if (
    error instanceof MailMessageNotFoundError ||
    (error instanceof ProviderError && error.status === 404)
  )
    return c.json({ error: msg(c, "mailMessageGone") }, 404)
  if (error instanceof ReauthRequiredError)
    return c.json({ error: msg(c, "mailReconnect"), reauth: true }, 409)
  if (error instanceof MailNotConfiguredError)
    return c.json({ error: msg(c, "mailNotConfigured") }, 503)
  if (error instanceof UploadTooLargeError)
    return c.json({ error: msg(c, "attachmentsTooLarge") }, 413)
  if (
    error instanceof UploadNotFoundError ||
    error instanceof UploadIncompleteError
  )
    return c.json({ error: msg(c, "attachmentMissing") }, 400)
  if (error instanceof UnsupportedActionError)
    return c.json({ error: msg(c, "mailCantDeleteForever") }, 400)
  if (error instanceof InvalidSplitError)
    return c.json({ error: msg(c, "mailSplitInvalid") }, 400)
  if (error instanceof SharedMailboxError)
    return c.json({ error: msg(c, "mailSharedInvalid") }, 400)
  // Microsoft refuses mail written as an address the person may not send as.
  if (error instanceof ProviderError && /SendAsDenied/i.test(error.code ?? ""))
    return c.json({ error: msg(c, "mailSendAsDenied") }, 403)
  // Still refused after trying again: nothing happened, so trying later is safe.
  if (isRateLimited(error)) return c.json({ error: msg(c, "mailBusy") }, 429)
  if (error instanceof AiBudgetError)
    return c.json({ error: msg(c, "aiLimitReached"), aiLimit: true }, 429)
  if (error instanceof TooManyError)
    return c.json({ error: msg(c, error.messageKey) }, 429)
  report("Mail request failed", error)
  return c.json({ error: msg(c, "mailProviderFailed") }, 502)
}

const DAY_MS = 24 * 60 * 60 * 1000
/** Messages one user may send in a day. Well above real use; stops an account being used to mail in bulk. */
const dailySendLimit = () => Number(process.env.MAIL_DAILY_SEND_LIMIT) || 400

/** Counts one message about to be sent, scheduled ones included, and refuses past the day's limit. */
async function countSend(userId: string) {
  if (await overLimit(`mail-send:${userId}`, dailySendLimit(), DAY_MS))
    throw new TooManyError("mailSendLimit")
}

/** Asked-for AI (writing, translating): a person never needs more than this in a minute. */
async function countAiRequest(userId: string) {
  if (await overLimit(`mail-ai:${userId}`, 30, 60_000))
    throw new TooManyError("aiTooFast")
}

export const mailRoutes = new Hono<AppEnv>()

const preferencesBody = z
  .object({
    summaries: z.boolean(),
    codes: z.boolean(),
    aiWriting: z.boolean(),
    remoteImages: z.boolean(),
    parcels: z.boolean(),
    unsubscribe: z.boolean(),
    senders: z.boolean(),
    invoices: z.boolean(),
    todos: z.boolean(),
    pins: z.boolean(),
    replySuggestions: z.boolean(),
    screener: z.boolean(),
    sidebar: z
      .object({
        main: z.array(z.enum(NAV_ITEMS)).max(20),
        more: z.array(z.enum(NAV_ITEMS)).max(20),
        hidden: z.array(z.enum(NAV_ITEMS)).max(20),
      })
      .nullable(),
  })
  .partial()
  .refine((change) => Object.keys(change).length > 0)

// Settings that follow the account to every device.
mailRoutes.get("/preferences", requireSession, async (c) =>
  c.json(
    { preferences: await readPreferences(c.get("session").user.id) },
    200,
    noStore
  )
)

mailRoutes.patch(
  "/preferences",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, preferencesBody)
    if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
    return c.json(
      { preferences: await savePreferences(c.get("session").user.id, body) },
      200,
      noStore
    )
  }
)

mailRoutes.get("/accounts", requireSession, async (c) =>
  c.json({ accounts: await listAccounts(await viewerOf(c)) }, 200, noStore)
)

mailRoutes.post(
  "/connect/:provider",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const provider = c.req.param("provider")
    if (!isMailProvider(provider))
      return c.json({ error: msg(c, "invalidRequest") }, 400)
    const user = c.get("session").user
    if (provider === "gmail" && !(await canUse(user, "gmail")))
      return c.json(
        { error: msg(c, "gmailInviteOnly"), gmailInvite: true },
        403
      )
    // The first-run steps ask to come back to them; anything else goes to the mail app.
    const body = (await c.req.json().catch(() => null)) as {
      returnTo?: unknown
      shared?: unknown
    } | null
    const returnTo =
      body?.returnTo === "welcome"
        ? "welcome"
        : body?.returnTo === "ios"
          ? "ios"
          : undefined
    // A shared mailbox: the person signs in as themselves and names the mailbox shared with them.
    const shared =
      typeof body?.shared === "string" ? body.shared.slice(0, 400) : undefined
    try {
      return c.json(
        {
          url: await startConnect(
            await viewerOf(c),
            provider,
            returnTo,
            shared
          ),
        },
        200,
        noStore
      )
    } catch (error) {
      return failure(c, error)
    }
  }
)

// For the IT admin of an organization that approves apps centrally; the link is
// the same for everyone, so it may be read by anyone signed in.
mailRoutes.get("/outlook/admin-consent", requireSession, (c) => {
  try {
    return c.json({ url: outlookAdminConsentUrl() }, 200, noStore)
  } catch (error) {
    return failure(c, error)
  }
})

/** Where the iPhone app's browser sheet ends: a scheme only the app's own sheet listens to. */
const IOS_CONNECT = "evenmail://connect"

/** Microsoft's way of saying "only your admin may approve this app". */
const NEEDS_ADMIN = /AADSTS(90094|900941|65001|650052|50105)|admin/i

/** What an admin sees after approving (or not): they may have no account here at all. */
function adminConsentPage(c: Context, approved: boolean) {
  const nl = languageOf(c) === "nl"
  const title = approved
    ? nl
      ? "Even mailen is goedgekeurd"
      : "Even mailen is approved"
    : nl
      ? "Even mailen is niet goedgekeurd"
      : "Even mailen was not approved"
  const body = approved
    ? nl
      ? "Iedereen in je organisatie kan nu een Outlook-mailbox koppelen. Je kunt dit venster sluiten."
      : "Everyone in your organization can now connect an Outlook mailbox. You can close this window."
    : nl
      ? "Er is niets veranderd. Open de link opnieuw om het nog eens te proberen."
      : "Nothing changed. Open the link again to try once more."
  return c.html(
    `<!doctype html><html lang="${nl ? "nl" : "en"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:20vh auto;padding:0 1.5rem;color:#1a1a1a;background:#fff}@media(prefers-color-scheme:dark){body{color:#eee;background:#111}}h1{font-size:1.25rem}</style></head><body><h1>${title}</h1><p>${body}</p></body></html>`,
    200,
    noStore
  )
}

// Reached by a top-level redirect from the provider, so failures go back to the
// web app as a code in the URL instead of a JSON body nobody would see.
mailRoutes.get("/callback/:provider", async (c) => {
  const provider = c.req.param("provider")
  const state = c.req.query("state")
  const code = c.req.query("code")
  // An admin coming back from approving the app for their organization.
  if (
    provider === "outlook" &&
    (c.req.query("admin_consent") || state === "admin")
  )
    return adminConsentPage(
      c,
      /^true$/i.test(c.req.query("admin_consent") ?? "") &&
        !c.req.query("error")
    )
  const returnTo = state ? await connectReturn(state) : null
  const ios = returnTo === "ios" || returnTo === "ios-plan"
  const back = returnTo ? `${env.appWebUrl}/${returnTo}` : env.mailWebUrl
  const fail = (code: ConnectErrorCode) =>
    c.redirect(ios ? `${IOS_CONNECT}?error=${code}` : `${back}/?error=${code}`)
  if (c.req.query("error"))
    return fail(
      provider === "outlook" &&
        NEEDS_ADMIN.test(c.req.query("error_description") ?? "")
        ? "admin_consent"
        : "denied"
    )
  if (!isMailProvider(provider) || !state || !code) return fail("failed")
  // The iPhone app's browser sheet carries no session of ours. Nothing is traded
  // here: the app gets the provider's answer and finishes it signed in, below.
  if (ios)
    return c.redirect(
      `${IOS_CONNECT}?provider=${provider}&state=${encodeURIComponent(state)}&code=${encodeURIComponent(code)}`
    )

  const session = await getAuth().api.getSession({ headers: c.req.raw.headers })
  if (!session) return fail("session")
  if (provider === "gmail" && !(await canUse(session.user, "gmail")))
    return fail("denied")
  try {
    const { account, alreadySynced } = await finishConnect(
      session.user.id,
      provider,
      state,
      code,
      () => ensurePersonalOrganization(session.user.id)
    )
    defer(() => ensureWatch(account))
    // Its past year is fetched in the background, whether or not the app stays open;
    // a mailbox someone already has here comes with its mail.
    if (!alreadySynced) defer(() => startBackfill(account.id))
    // Other windows (the desktop app, another tab) show the new mailbox or calendars.
    defer(() => notifyMailChanged(session.user.id))
    return c.redirect(`${back}/?connected=1`)
  } catch (error) {
    if (error instanceof ConnectExpiredError) return fail("expired")
    if (error instanceof MissingScopeError) return fail("missing_scope")
    if (error instanceof SharedMailboxError)
      return fail(`shared_${error.reason}`)
    report("Mail connect failed", error)
    return fail("failed")
  }
})

const finishBody = z.object({
  state: z.string().min(1).max(500),
  code: z.string().min(1).max(4000),
})

// The iPhone app's half of the callback above: the same finish, for whoever the
// app's own token says is signed in. The state still only works for its starter.
mailRoutes.post(
  "/connect/:provider/finish",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const provider = c.req.param("provider")
    const body = finishBody.safeParse(await c.req.json().catch(() => null))
    if (!isMailProvider(provider) || !body.success)
      return c.json({ error: msg(c, "invalidRequest") }, 400)
    const user = c.get("session").user
    const refuse = (code: ConnectErrorCode, status: 400 | 403 | 502) =>
      c.json({ error: msg(c, "invalidRequest"), code }, status)
    if (provider === "gmail" && !(await canUse(user, "gmail")))
      return refuse("denied", 403)
    const returnTo = await connectReturn(body.data.state)
    if (returnTo !== "ios" && returnTo !== "ios-plan")
      return refuse("expired", 400)
    try {
      const { account, alreadySynced } = await finishConnect(
        user.id,
        provider,
        body.data.state,
        body.data.code,
        () => ensurePersonalOrganization(user.id)
      )
      defer(() => ensureWatch(account))
      if (!alreadySynced) defer(() => startBackfill(account.id))
      defer(() => notifyMailChanged(user.id))
      return c.json({ ok: true, accountId: account.id }, 200, noStore)
    } catch (error) {
      if (error instanceof ConnectExpiredError) return refuse("expired", 400)
      if (error instanceof MissingScopeError)
        return refuse("missing_scope", 400)
      if (error instanceof SharedMailboxError)
        return refuse(`shared_${error.reason}`, 400)
      report("Mail connect failed", error)
      return refuse("failed", 502)
    }
  }
)

mailRoutes.get("/accounts/:id/inbox", requireSession, async (c) => {
  try {
    const summary = await readInboxSummary(await viewerOf(c), c.req.param("id"))
    return c.json(summary, 200, noStore)
  } catch (error) {
    return failure(c, error)
  }
})

// Called repeatedly by the client until `done`; each call does what fits in one function run.
mailRoutes.post(
  "/accounts/:id/sync",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    try {
      return c.json(
        await syncAccount(await viewerOf(c), c.req.param("id")),
        200,
        noStore
      )
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.get("/threads", requireSession, async (c) => {
  try {
    const folder = c.req.query("folder")
    if (folder !== undefined && !isMailFolder(folder))
      return c.json({ error: msg(c, "invalidRequest") }, 400)
    const userId = c.get("session").user.id
    const page = await listThreads(await viewerOf(c), {
      accountId: c.req.query("account"),
      cursor: c.req.query("cursor"),
      folder,
    })
    // Snoozes and scheduled mail whose moment passed unnoticed are done now, after answering.
    if (!c.req.query("cursor")) defer(() => catchUp(userId))
    return c.json(page, 200, noStore)
  } catch (error) {
    if (error instanceof InvalidThreadCursorError)
      return c.json({ error: msg(c, "invalidRequest") }, 400)
    return failure(c, error)
  }
})

const writeBody = z.object({
  instruction: z.string().trim().min(1).max(2000),
  draft: z.string().max(20_000).default(""),
  subject: z.string().max(500).default(""),
  hasSignature: z.boolean().default(false),
  forward: z.boolean().default(false),
})

function writeFailure(c: Context, error: unknown) {
  if (error instanceof WriteNotConfiguredError)
    return c.json({ error: msg(c, "writeUnavailable") }, 503)
  if (error instanceof WriteFailedError)
    return c.json({ error: msg(c, "writeFailed") }, 502)
  return failure(c, error)
}

const writeRequest = (
  c: Context<AppEnv>,
  body: z.infer<typeof writeBody>
): WriteRequest => ({
  ...body,
  senderName: c.get("session").user.name ?? "",
})

/** Plain text as it is written, never buffered on the way. */
const streamed = (c: Context, stream: ReadableStream<Uint8Array>) =>
  c.body(stream, 200, {
    ...noStore,
    "Content-Type": "text/plain; charset=utf-8",
    "X-Accel-Buffering": "no",
  })

// Sent to a language model on request only; neither the instruction nor the answer is kept.
mailRoutes.post("/write", requireTrustedOrigin, requireSession, async (c) => {
  const body = await readBody(c, writeBody)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  try {
    const userId = c.get("session").user.id
    await countAiRequest(userId)
    return streamed(
      c,
      await streamMessage(writeRequest(c, body), {
        userId,
        language: languageOf(c),
      })
    )
  } catch (error) {
    return writeFailure(c, error)
  }
})

mailRoutes.post(
  "/threads/:id/write",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, writeBody)
    if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
    try {
      const conversation = await ownedMessage(
        await viewerOf(c),
        c.req.param("id")
      )
      const { messages } = await readConversation(conversation, {
        includeHidden: conversation.hidden,
      })
      const userId = c.get("session").user.id
      await countAiRequest(userId)
      return streamed(
        c,
        await streamMessage(writeRequest(c, body), {
          userId,
          language: languageOf(c),
          conversation: messages,
        })
      )
    } catch (error) {
      return writeFailure(c, error)
    }
  }
)

// Mail bodies pass through on request and are never written anywhere.
// Read live, summed up, and not kept: the summary goes to the reader only.
// Past the month's AI allowance no model is asked; a code is still found without one.
const summaryOptions = async (c: Context<AppEnv>) => ({
  useModel:
    c.req.query("ai") !== "0" &&
    !(await overAiBudget(c.get("session").user.id)),
  findCodes: c.req.query("codes") !== "0",
})

// A brand's own logo (BIMI) for an avatar. Only the domain is looked up, by this server.
mailRoutes.get("/sender-logo", requireSession, async (c) => {
  const domain = (c.req.query("domain") ?? "").toLowerCase()
  if (!validDomain(domain))
    return c.json({ error: msg(c, "invalidRequest") }, 400)
  const logo = await senderLogo(domain)
  // Logos change rarely; the reader's browser keeps it for a week.
  return c.json({ logo }, 200, { "Cache-Control": "private, max-age=604800" })
})

// Made once per newest message and kept; the mail itself isn't.
mailRoutes.get("/threads/:id/summary", requireSession, async (c) => {
  try {
    const conversation = await ownedMessage(
      await viewerOf(c),
      c.req.param("id")
    )
    return c.json(
      await summaryFor(conversation, languageOf(c), await summaryOptions(c)),
      200,
      noStore
    )
  } catch (error) {
    if (error instanceof SummaryFailedError)
      return c.json({ error: msg(c, "summaryFailed") }, 502)
    return failure(c, error)
  }
})

/** Three replies under mail that asks for one, none otherwise; made once per newest message and kept. */
async function repliesAnswer(c: Context<AppEnv>, conversation: Conversation) {
  const user = c.get("session").user
  try {
    if (
      !(await replySuggestionsEnabled(user.id)) ||
      (await overAiBudget(user.id))
    )
      return c.json({ replies: [] }, 200, noStore)
    return c.json(
      {
        replies: await repliesFor(conversation, languageOf(c), user.name ?? ""),
      },
      200,
      noStore
    )
  } catch (error) {
    if (error instanceof RepliesFailedError)
      return c.json({ error: msg(c, "summaryFailed") }, 502)
    return failure(c, error)
  }
}

mailRoutes.get("/threads/:id/replies", requireSession, async (c) => {
  try {
    return await repliesAnswer(
      c,
      await ownedMessage(await viewerOf(c), c.req.param("id"))
    )
  } catch (error) {
    return failure(c, error)
  }
})

mailRoutes.get(
  "/accounts/:id/conversation/replies",
  requireSession,
  async (c) => {
    try {
      const conversation = await conversationOf(c)
      if (!conversation) return c.json({ error: msg(c, "invalidRequest") }, 400)
      return await repliesAnswer(c, {
        ...conversation,
        hidden: c.req.query("hidden") === "1",
      })
    } catch (error) {
      return failure(c, error)
    }
  }
)

/** One message in the reader's language, on request; neither it nor the translation is kept. */
const messageParam = z.string().min(1).max(1000)
async function translationAnswer(
  c: Context<AppEnv>,
  conversation: Conversation
) {
  const messageId = messageParam.safeParse(c.req.query("message"))
  if (!messageId.success)
    return c.json({ error: msg(c, "invalidRequest") }, 400)
  try {
    await countAiRequest(c.get("session").user.id)
    return c.json(
      await translateMessage(conversation, messageId.data, languageOf(c)),
      200,
      noStore
    )
  } catch (error) {
    if (error instanceof MessageNotFoundError)
      return c.json({ error: msg(c, "invalidRequest") }, 404)
    if (error instanceof TranslateFailedError)
      return c.json({ error: msg(c, "translateFailed") }, 502)
    return failure(c, error)
  }
}

mailRoutes.get("/threads/:id/translation", requireSession, async (c) => {
  try {
    return await translationAnswer(
      c,
      await ownedMessage(await viewerOf(c), c.req.param("id"))
    )
  } catch (error) {
    return failure(c, error)
  }
})

mailRoutes.get(
  "/accounts/:id/conversation/translation",
  requireSession,
  async (c) => {
    try {
      const conversation = await conversationOf(c)
      if (!conversation) return c.json({ error: msg(c, "invalidRequest") }, 400)
      return await translationAnswer(c, {
        ...conversation,
        hidden: c.req.query("hidden") === "1",
      })
    } catch (error) {
      return failure(c, error)
    }
  }
)

// Parcels: carrier, tracking code and link, and status are kept; the mail isn't.
// Opening the list first reads shipping mail it hasn't seen, within a time budget.
mailRoutes.get("/shipments", requireSession, async (c) => {
  try {
    const userId = c.get("session").user.id
    // Turned off: no shipping mail is read.
    if (!(await parcelsEnabled(userId)))
      return c.json({ shipments: [], complete: true }, 200, noStore)
    return c.json(
      { shipments: await listShipments(await viewerOf(c)) },
      200,
      noStore
    )
  } catch (error) {
    return failure(c, error)
  }
})

// Invoices: who, how much, by when and whether paid are kept; the mail isn't.
mailRoutes.get("/invoices", requireSession, async (c) => {
  try {
    const userId = c.get("session").user.id
    if (!(await invoicesEnabled(userId)))
      return c.json({ invoices: [], complete: true }, 200, noStore)
    return c.json(
      { invoices: await listInvoices(await viewerOf(c)) },
      200,
      noStore
    )
  } catch (error) {
    return failure(c, error)
  }
})

// Reading mail not seen yet is separate from the list, so the list shows at once.
mailRoutes.post(
  "/shipments/scan",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    try {
      const userId = c.get("session").user.id
      if (!(await parcelsEnabled(userId)))
        return c.json({ done: true, read: 0 }, 200, noStore)
      return c.json(await scanShipments(await viewerOf(c)), 200, noStore)
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.post(
  "/invoices/scan",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    try {
      const userId = c.get("session").user.id
      if (!(await invoicesEnabled(userId)))
        return c.json({ done: true, read: 0 }, 200, noStore)
      return c.json(await scanInvoices(await viewerOf(c)), 200, noStore)
    } catch (error) {
      return failure(c, error)
    }
  }
)

// A parcel put right by hand: removed from the list, or marked as arrived.
const shipmentBody = z.object({ action: z.enum(SHIPMENT_ACTIONS) })
mailRoutes.post(
  "/threads/:id/shipment",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, shipmentBody)
    if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
    try {
      const viewer = await viewerOf(c)
      const conversation = await ownedMessage(viewer, c.req.param("id"))
      return c.json(
        await changeShipment(viewer, conversation, body.action),
        200,
        noStore
      )
    } catch (error) {
      return failure(c, error)
    }
  }
)

// "Not recognised well": out of the list, and a report to improve the reading.
const reportBody = z.object({
  kind: z.enum(RECOGNITION_KINDS),
  reason: z.enum(REPORT_REASONS),
})
mailRoutes.post(
  "/threads/:id/recognition/report",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, reportBody)
    if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
    try {
      const conversation = await ownedMessage(
        await viewerOf(c),
        c.req.param("id")
      )
      return c.json(
        await reportRecognition(conversation, body.kind, body.reason),
        200,
        noStore
      )
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.get("/threads/:id/invoice", requireSession, async (c) => {
  try {
    const userId = c.get("session").user.id
    if (!(await invoicesEnabled(userId)))
      return c.json({ invoice: null }, 200, noStore)
    return c.json(
      {
        invoice: await invoiceForConversation(
          await ownedMessage(await viewerOf(c), c.req.param("id"))
        ),
      },
      200,
      noStore
    )
  } catch (error) {
    return failure(c, error)
  }
})

mailRoutes.get(
  "/accounts/:id/conversation/invoice",
  requireSession,
  async (c) => {
    try {
      if (!(await invoicesEnabled(c.get("session").user.id)))
        return c.json({ invoice: null }, 200, noStore)
      const conversation = await conversationOf(c)
      if (!conversation) return c.json({ error: msg(c, "invalidRequest") }, 400)
      const hidden = c.req.query("hidden") === "1"
      return c.json(
        { invoice: await invoiceForConversation({ ...conversation, hidden }) },
        200,
        noStore
      )
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.get("/threads/:id/shipment", requireSession, async (c) => {
  try {
    const userId = c.get("session").user.id
    if (!(await parcelsEnabled(userId)))
      return c.json({ shipment: null }, 200, noStore)
    const conversation = await ownedMessage(
      await viewerOf(c),
      c.req.param("id")
    )
    return c.json(
      { shipment: await shipmentForConversation(conversation) },
      200,
      noStore
    )
  } catch (error) {
    return failure(c, error)
  }
})

// Unsubscribing: the browser names the message; its headers are read here, from the provider.
const unsubscribeBody = z.object({ messageId: z.string().min(1).max(1000) })

const unsubscribed = async (c: Context, conversation: Conversation | null) => {
  const body = await readBody(c, unsubscribeBody)
  if (!body || !conversation)
    return c.json({ error: msg(c, "invalidRequest") }, 400)
  try {
    return c.json(
      await unsubscribeFrom(conversation, body.messageId),
      200,
      noStore
    )
  } catch (error) {
    if (error instanceof NothingToUnsubscribeError)
      return c.json({ error: msg(c, "invalidRequest") }, 400)
    return failure(c, error)
  }
}

mailRoutes.post(
  "/threads/:id/unsubscribe",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    try {
      return await unsubscribed(
        c,
        await ownedMessage(await viewerOf(c), c.req.param("id"))
      )
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.post(
  "/accounts/:id/conversation/unsubscribe",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    try {
      const conversation = await conversationOf(c)
      return await unsubscribed(
        c,
        conversation && {
          ...conversation,
          hidden: c.req.query("hidden") === "1",
        }
      )
    } catch (error) {
      return failure(c, error)
    }
  }
)

// Pinned to the top of the inbox: ours alone, as neither Gmail nor Outlook pins.
mailRoutes.get("/pins", requireSession, async (c) => {
  const userId = c.get("session").user.id
  if (!(await pinsEnabled(userId))) return c.json({ threads: [] }, 200, noStore)
  return c.json(
    {
      threads: await listPins(
        await viewerOf(c),
        c.req.query("account") || undefined
      ),
    },
    200,
    noStore
  )
})

const pinBody = z.object({ pinned: z.boolean() })

mailRoutes.post(
  "/threads/:id/pin",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, pinBody)
    if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
    try {
      return c.json(
        await pin(
          await ownedMessage(await viewerOf(c), c.req.param("id")),
          body.pinned
        ),
        200,
        noStore
      )
    } catch (error) {
      return failure(c, error)
    }
  }
)

// Tasks in Even doen from mail, linked to their conversation.
mailRoutes.get("/todo-lists", requireSession, async (c) =>
  c.json({ lists: await todoLists(c.get("session").user.id) }, 200, noStore)
)

const todoBody = z.object({
  listId: z.uuid(),
  title: z.string().trim().min(1).max(500),
})

mailRoutes.post(
  "/threads/:id/todo",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, todoBody)
    if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
    try {
      const userId = c.get("session").user.id
      return c.json(
        {
          todo: await createTodoFromMail(
            userId,
            await ownedMessage(await viewerOf(c), c.req.param("id")),
            body
          ),
        },
        200,
        noStore
      )
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.post(
  "/accounts/:id/conversation/todo",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, todoBody)
    if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
    try {
      const conversation = await conversationOf(c)
      if (!conversation) return c.json({ error: msg(c, "invalidRequest") }, 400)
      return c.json(
        {
          todo: await createTodoFromMail(
            c.get("session").user.id,
            conversation,
            body
          ),
        },
        200,
        noStore
      )
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.get("/threads/:id/todos", requireSession, async (c) => {
  try {
    const userId = c.get("session").user.id
    return c.json(
      {
        todos: await todosForConversation(
          userId,
          await ownedMessage(await viewerOf(c), c.req.param("id"))
        ),
      },
      200,
      noStore
    )
  } catch (error) {
    return failure(c, error)
  }
})

mailRoutes.get(
  "/accounts/:id/conversation/todos",
  requireSession,
  async (c) => {
    try {
      const conversation = await conversationOf(c)
      if (!conversation) return c.json({ error: msg(c, "invalidRequest") }, 400)
      return c.json(
        {
          todos: await todosForConversation(
            c.get("session").user.id,
            conversation
          ),
        },
        200,
        noStore
      )
    } catch (error) {
      return failure(c, error)
    }
  }
)

// Tidying up per sender: who fills the inbox, and everything from them at once.
mailRoutes.get("/senders", requireSession, async (c) =>
  c.json(
    {
      senders: await listSenders(
        await viewerOf(c),
        c.req.query("account") || undefined
      ),
    },
    200,
    noStore
  )
)

mailRoutes.get("/senders/conversations", requireSession, async (c) => {
  const email = z.email().max(320).safeParse(c.req.query("email"))
  if (!email.success) return c.json({ error: msg(c, "invalidRequest") }, 400)
  const threads = await senderConversations(
    await viewerOf(c),
    email.data,
    c.req.query("account") || undefined
  )
  return c.json({ threads }, 200, noStore)
})

const senderBody = z.object({
  email: z.email().max(320),
  action: z.enum(["archive", "read", "trash"]),
  account: z.string().min(1).max(100).optional(),
})

// One round: as much as fits in the time budget. The app calls again while some remain.
mailRoutes.post(
  "/senders/action",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, senderBody)
    if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
    try {
      return c.json(
        await actOnSender(
          await viewerOf(c),
          body.email,
          body.action,
          body.account
        ),
        200,
        noStore
      )
    } catch (error) {
      return failure(c, error)
    }
  }
)

// The screener: senders the user doesn't know yet wait here until let in or blocked.
mailRoutes.get("/screener", requireSession, async (c) =>
  c.json(
    {
      senders: await listScreened(
        await viewerOf(c),
        c.req.query("account") || undefined
      ),
    },
    200,
    noStore
  )
)

mailRoutes.get("/screener/rules", requireSession, async (c) =>
  c.json({ rules: await listRules(c.get("session").user.id) }, 200, noStore)
)

const screenerBody = z.object({
  email: z.email().max(320),
  /** "forget" takes a decision back. */
  decision: z.enum(["allowed", "blocked", "forget"]),
})

// Blocking also puts away what they sent, one round at a time: the app calls again while some remain.
mailRoutes.post(
  "/screener/decision",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, screenerBody)
    if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
    try {
      const viewer = await viewerOf(c)
      if (body.decision === "blocked")
        return c.json(await blockSender(viewer, body.email), 200, noStore)
      await decide(
        viewer.userId,
        body.email,
        body.decision === "forget" ? null : body.decision
      )
      return c.json({ handled: 0, remaining: 0 }, 200, noStore)
    } catch (error) {
      return failure(c, error)
    }
  }
)

// Snoozing and sending later. A moment must lie ahead, within two years.
const moment = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value))
  .refine(
    (date) =>
      date.getTime() > Date.now() - 60_000 &&
      date.getTime() < Date.now() + 2 * 365 * 86_400_000
  )
const snoozeBody = z.object({ until: moment })

mailRoutes.get("/snoozes", requireSession, async (c) =>
  c.json(await listSnoozes(await viewerOf(c)), 200, noStore)
)

mailRoutes.post(
  "/threads/:id/snooze",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, snoozeBody)
    if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
    try {
      const conversation = await ownedMessage(
        await viewerOf(c),
        c.req.param("id")
      )
      return c.json(await snooze(conversation, body.until), 200, noStore)
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.delete(
  "/threads/:id/snooze",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    try {
      await unsnooze(await ownedMessage(await viewerOf(c), c.req.param("id")))
      return c.json({ ok: true }, 200, noStore)
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.get("/scheduled", requireSession, async (c) =>
  c.json({ scheduled: await listScheduled(await viewerOf(c)) }, 200, noStore)
)

mailRoutes.post(
  "/accounts/:id/scheduled",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, draftBody.extend({ sendAt: moment }))
    if (!body || body.to.length + body.cc.length + body.bcc.length === 0)
      return c.json({ error: msg(c, "invalidRequest") }, 400)
    try {
      const userId = c.get("session").user.id
      const { sendAt, ...draft } = body
      const files = await loadAttachments(userId, draft.attachments)
      await countSend(c.get("session").user.id)
      return c.json(
        await scheduleSend(
          await viewerOf(c),
          c.req.param("id"),
          { ...draft, attachments: files },
          sendAt
        ),
        200,
        noStore
      )
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.delete(
  "/scheduled/:id",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    try {
      return c.json(
        await cancelScheduled(c.get("session").user.id, c.req.param("id")),
        200,
        noStore
      )
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.post(
  "/scheduled/:id/send",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    try {
      await sendScheduledNow(c.get("session").user.id, c.req.param("id"))
      return c.json({ ok: true }, 200, noStore)
    } catch (error) {
      return failure(c, error)
    }
  }
)

// The background fetch of a new mailbox's past year (trigger/mail-backfill.ts): one round per call.
const backfillBody = z.object({ accountId: z.string().min(1).max(100) })
mailRoutes.post("/jobs/backfill", async (c) => {
  const secret = process.env.MAIL_JOBS_SECRET
  const header = c.req.header("authorization")
  if (!secret || !header || !secretsMatch(header, `Bearer ${secret}`))
    return c.body(null, 401)
  const body = await readBody(c, backfillBody)
  if (!body) return c.json({ error: "invalid job" }, 400)
  const account = await getDb().mailAccount.findUnique({
    where: { id: body.accountId },
  })
  if (!account) return c.body(null, 404)
  if (account.status !== "active") return c.body(null, 409)
  try {
    return c.json(await syncMailbox(account), 200, noStore)
  } catch (error) {
    return failure(c, error)
  }
})

// Evi's reading of a mailbox (trigger/mail-evi-index.ts): one batch per call.
mailRoutes.post("/jobs/evi-index", async (c) => {
  const secret = process.env.MAIL_JOBS_SECRET
  const header = c.req.header("authorization")
  if (!secret || !header || !secretsMatch(header, `Bearer ${secret}`))
    return c.body(null, 401)
  const body = await readBody(c, backfillBody)
  if (!body) return c.json({ error: "invalid job" }, 400)
  const account = await getDb().mailAccount.findUnique({
    where: { id: body.accountId },
  })
  if (!account) return c.body(null, 404)
  if (account.status !== "active") return c.body(null, 409)
  try {
    return c.json(await indexRound(account.id), 200, noStore)
  } catch (error) {
    if (error instanceof ReauthRequiredError) return c.body(null, 409)
    return failure(c, error)
  }
})

// Which mailboxes Evi may read, and how far along reading them is.
mailRoutes.get("/evi-index", requireSession, async (c) => {
  try {
    return c.json(
      { mailboxes: await eviIndexStatus(await viewerOf(c)) },
      200,
      noStore
    )
  } catch (error) {
    return failure(c, error)
  }
})

// Allowing keeps the mailbox's text for Evi; stopping deletes it at once.
mailRoutes.put(
  "/accounts/:id/evi-index",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, z.object({ enabled: z.boolean() }))
    if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
    try {
      await setEviIndex(await viewerOf(c), c.req.param("id"), body.enabled)
      return c.json({ ok: true }, 200, noStore)
    } catch (error) {
      return failure(c, error)
    }
  }
)

// Trigger.dev knocks here at a job's moment, with the shared secret.
const jobBody = z.object({ kind: z.enum(["snooze", "send"]), id: z.uuid() })
mailRoutes.post("/jobs/run", async (c) => {
  const secret = process.env.MAIL_JOBS_SECRET
  const header = c.req.header("authorization")
  if (!secret || !header || !secretsMatch(header, `Bearer ${secret}`))
    return c.body(null, 401)
  const body = await readBody(c, jobBody)
  if (!body) return c.json({ error: "invalid job" }, 400)
  return c.json({ done: await runJob(body) }, 200, noStore)
})

mailRoutes.get("/threads/:id", requireSession, async (c) => {
  try {
    return c.json(
      await readThread(await viewerOf(c), c.req.param("id")),
      200,
      noStore
    )
  } catch (error) {
    return failure(c, error)
  }
})

mailRoutes.post(
  "/threads/:id/actions",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, actionBody)
    if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
    try {
      await actOnThread(await viewerOf(c), c.req.param("id"), body.action)
      return c.json({ ok: true }, 200, noStore)
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.post(
  "/threads/:id/reply",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, replyBody)
    if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
    try {
      const userId = c.get("session").user.id
      await countSend(c.get("session").user.id)
      await replyToThread(await viewerOf(c), c.req.param("id"), {
        ...body,
        attachments: await loadAttachments(userId, body.attachments),
      })
      await deleteUploads(
        userId,
        body.attachments.map((file) => file.uploadId)
      )
      return c.json({ ok: true }, 200, noStore)
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.post(
  "/threads/:id/forward",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, forwardBody)
    if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
    try {
      await countSend(c.get("session").user.id)
      await forwardThread(await viewerOf(c), c.req.param("id"), body)
      return c.json({ ok: true }, 200, noStore)
    } catch (error) {
      return failure(c, error)
    }
  }
)

// POST because provider ids can outgrow a URL. Always a download, never rendered:
// the file comes from a stranger and must not run on this origin.
mailRoutes.post(
  "/threads/:id/attachment",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, attachmentBody)
    if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
    try {
      const bytes = await readAttachment(
        await viewerOf(c),
        c.req.param("id"),
        body
      )
      // Streamed, because Vercel caps buffered responses at 4.5 MB.
      return new Response(new Blob([bytes as BlobPart]).stream(), {
        headers: {
          ...noStore,
          "Content-Type": "application/octet-stream",
          "Content-Disposition": "attachment",
          "X-Content-Type-Options": "nosniff",
        },
      })
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.post(
  "/accounts/:id/send",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, sendBody)
    if (!body || body.to.length + body.cc.length + body.bcc.length === 0)
      return c.json({ error: msg(c, "invalidRequest") }, 400)
    try {
      const userId = c.get("session").user.id
      await countSend(c.get("session").user.id)
      await sendMessage(await viewerOf(c), c.req.param("id"), {
        ...body,
        attachments: await loadAttachments(userId, body.attachments),
      })
      await deleteUploads(
        userId,
        body.attachments.map((file) => file.uploadId)
      )
      return c.json({ ok: true }, 200, noStore)
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.get("/drafts", requireSession, async (c) =>
  c.json(await listDrafts(await viewerOf(c)), 200, noStore)
)

// Like mail bodies, drafts pass through and are never written here.
mailRoutes.get("/accounts/:id/drafts/:draftId", requireSession, async (c) => {
  try {
    const userId = c.get("session").user.id
    const saved = await readDraft(
      await viewerOf(c),
      c.req.param("id"),
      c.req.param("draftId")
    )
    // Its files become uploads, so the client refers to them like freshly attached ones.
    const draft = {
      ...saved,
      attachments: await Promise.all(
        saved.attachments.map((file) => storeAsUpload(userId, file))
      ),
    }
    return c.json(draft, 200, noStore)
  } catch (error) {
    return failure(c, error)
  }
})

mailRoutes.post(
  "/accounts/:id/drafts",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, draftBody)
    if (!body || !isDraftWorthKeeping(body))
      return c.json({ error: msg(c, "invalidRequest") }, 400)
    try {
      const userId = c.get("session").user.id
      const files = await loadAttachments(userId, body.attachments)
      return c.json(
        await saveDraft(await viewerOf(c), c.req.param("id"), {
          ...body,
          attachments: files,
        }),
        200,
        noStore
      )
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.post(
  "/accounts/:id/drafts/:draftId/send",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, draftBody)
    if (!body || body.to.length + body.cc.length + body.bcc.length === 0)
      return c.json({ error: msg(c, "invalidRequest") }, 400)
    try {
      const draftId = c.req.param("draftId")
      const userId = c.get("session").user.id
      const files = await loadAttachments(userId, body.attachments)
      await countSend(c.get("session").user.id)
      await sendDraft(await viewerOf(c), c.req.param("id"), {
        ...body,
        attachments: files,
        draftId,
      })
      await deleteUploads(
        userId,
        body.attachments.map((file) => file.uploadId)
      )
      return c.json({ ok: true }, 200, noStore)
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.delete(
  "/accounts/:id/drafts/:draftId",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    try {
      await deleteDraft(
        await viewerOf(c),
        c.req.param("id"),
        c.req.param("draftId")
      )
      return c.json({ ok: true }, 200, noStore)
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.get("/signatures", requireSession, async (c) =>
  c.json(
    { signatures: await listSignatures(c.get("session").user.id) },
    200,
    noStore
  )
)

mailRoutes.post(
  "/signatures",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, newSignatureBody)
    if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
    try {
      return c.json(
        await createSignature(c.get("session").user.id, body),
        200,
        noStore
      )
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.patch(
  "/signatures/:id",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, signatureBody)
    if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
    try {
      await updateSignature(c.get("session").user.id, c.req.param("id"), body)
      return c.json({ ok: true }, 200, noStore)
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.delete(
  "/signatures/:id",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    try {
      await deleteSignature(c.get("session").user.id, c.req.param("id"))
      return c.json({ ok: true }, 200, noStore)
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.get("/unread", requireSession, async (c) =>
  c.json(await unreadSummary(await viewerOf(c)), 200, noStore)
)

mailRoutes.get("/contacts", requireSession, async (c) => {
  const query = c.req.query("q") ?? ""
  if (query.length > 200)
    return c.json({ error: msg(c, "invalidRequest") }, 400)
  return c.json(
    { contacts: await suggestContacts(await viewerOf(c), query) },
    200,
    noStore
  )
})

mailRoutes.get("/search/quick", requireSession, async (c) => {
  const query = c.req.query("q")?.trim() ?? ""
  if (!query || query.length > MAX_SEARCH_LENGTH)
    return c.json({ error: msg(c, "invalidRequest") }, 400)
  return c.json(
    { hits: await quickSearch(await viewerOf(c), query) },
    200,
    noStore
  )
})

mailRoutes.get("/search", requireSession, async (c) => {
  const query = c.req.query("q")?.trim() ?? ""
  if (!query || query.length > MAX_SEARCH_LENGTH)
    return c.json({ error: msg(c, "invalidRequest") }, 400)
  return c.json(await searchMail(await viewerOf(c), query), 200, noStore)
})

// A conversation by provider id, for ones search found outside the synced inbox.
// The id goes in the query string: Graph ids contain "/" and "=".
const conversationId = z.string().min(1).max(1000)
async function conversationOf(c: Context<AppEnv>) {
  const threadId = conversationId.safeParse(c.req.query("thread"))
  if (!threadId.success) return null
  return ownedConversation(
    await viewerOf(c),
    c.req.param("id") ?? "",
    threadId.data
  )
}

mailRoutes.get("/accounts/:id/conversation", requireSession, async (c) => {
  try {
    const conversation = await conversationOf(c)
    if (!conversation) return c.json({ error: msg(c, "invalidRequest") }, 400)
    // Spam and trash only show when the conversation is opened from those folders.
    const includeHidden = c.req.query("hidden") === "1"
    return c.json(
      await readConversation(conversation, { includeHidden }),
      200,
      noStore
    )
  } catch (error) {
    return failure(c, error)
  }
})

mailRoutes.get(
  "/accounts/:id/conversation/shipment",
  requireSession,
  async (c) => {
    try {
      if (!(await parcelsEnabled(c.get("session").user.id)))
        return c.json({ shipment: null }, 200, noStore)
      const conversation = await conversationOf(c)
      if (!conversation) return c.json({ error: msg(c, "invalidRequest") }, 400)
      const hidden = c.req.query("hidden") === "1"
      return c.json(
        {
          shipment: await shipmentForConversation({ ...conversation, hidden }),
        },
        200,
        noStore
      )
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.get(
  "/accounts/:id/conversation/summary",
  requireSession,
  async (c) => {
    try {
      const conversation = await conversationOf(c)
      if (!conversation) return c.json({ error: msg(c, "invalidRequest") }, 400)
      const hidden = c.req.query("hidden") === "1"
      return c.json(
        await summaryFor(
          { ...conversation, hidden },
          languageOf(c),
          await summaryOptions(c)
        ),
        200,
        noStore
      )
    } catch (error) {
      if (error instanceof SummaryFailedError)
        return c.json({ error: msg(c, "summaryFailed") }, 502)
      return failure(c, error)
    }
  }
)

mailRoutes.post(
  "/accounts/:id/conversation/write",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, writeBody)
    try {
      const conversation = await conversationOf(c)
      if (!body || !conversation)
        return c.json({ error: msg(c, "invalidRequest") }, 400)
      const { messages } = await readConversation(conversation, {
        includeHidden: c.req.query("hidden") === "1",
      })
      const userId = c.get("session").user.id
      await countAiRequest(userId)
      return streamed(
        c,
        await streamMessage(writeRequest(c, body), {
          userId,
          language: languageOf(c),
          conversation: messages,
        })
      )
    } catch (error) {
      return writeFailure(c, error)
    }
  }
)

mailRoutes.post(
  "/accounts/:id/conversation/actions",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, actionBody)
    try {
      const conversation = await conversationOf(c)
      if (!body || !conversation)
        return c.json({ error: msg(c, "invalidRequest") }, 400)
      await actOnConversation(conversation, body.action)
      return c.json({ ok: true }, 200, noStore)
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.post(
  "/accounts/:id/conversation/reply",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, replyBody)
    try {
      const conversation = await conversationOf(c)
      if (!body || !conversation)
        return c.json({ error: msg(c, "invalidRequest") }, 400)
      const userId = c.get("session").user.id
      await countSend(c.get("session").user.id)
      await replyInConversation(conversation, {
        ...body,
        attachments: await loadAttachments(userId, body.attachments),
      })
      await deleteUploads(
        userId,
        body.attachments.map((file) => file.uploadId)
      )
      return c.json({ ok: true }, 200, noStore)
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.post(
  "/accounts/:id/conversation/forward",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, forwardBody)
    try {
      const conversation = await conversationOf(c)
      if (!body || !conversation)
        return c.json({ error: msg(c, "invalidRequest") }, 400)
      await countSend(c.get("session").user.id)
      await forwardFromConversation(conversation, body)
      return c.json({ ok: true }, 200, noStore)
    } catch (error) {
      return failure(c, error)
    }
  }
)

// Same as the thread attachment route: always a download, never rendered.
mailRoutes.post(
  "/accounts/:id/conversation/attachment",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, attachmentBody)
    try {
      const conversation = await conversationOf(c)
      if (!body || !conversation)
        return c.json({ error: msg(c, "invalidRequest") }, 400)
      const bytes = await attachmentInConversation(conversation, body)
      return new Response(new Blob([bytes as BlobPart]).stream(), {
        headers: {
          ...noStore,
          "Content-Type": "application/octet-stream",
          "Content-Disposition": "attachment",
          "X-Content-Type-Options": "nosniff",
        },
      })
    } catch (error) {
      return failure(c, error)
    }
  }
)

// Moneybird: what of a conversation went there, and handing it a file.
const moneybirdBody = z.object({
  messageId: z.string().min(1).max(1000),
  attachmentId: z.string().min(1).max(4000),
  name: z.string().min(1).max(255),
  contentType: z.string().max(200),
  size: z.number().int().min(0),
  administrationId: z
    .string()
    .regex(/^\d{1,30}$/)
    .optional(),
  subject: z.string().max(900).optional(),
})

mailRoutes.get("/threads/:id/moneybird", requireSession, async (c) => {
  try {
    const userId = c.get("session").user.id
    return c.json(
      await moneybirdForConversation(
        userId,
        await ownedMessage(await viewerOf(c), c.req.param("id"))
      ),
      200,
      noStore
    )
  } catch (error) {
    return failure(c, error)
  }
})

mailRoutes.get(
  "/accounts/:id/conversation/moneybird",
  requireSession,
  async (c) => {
    try {
      const conversation = await conversationOf(c)
      if (!conversation) return c.json({ error: msg(c, "invalidRequest") }, 400)
      return c.json(
        await moneybirdForConversation(c.get("session").user.id, conversation),
        200,
        noStore
      )
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.post(
  "/threads/:id/moneybird",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, moneybirdBody)
    if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
    try {
      const userId = c.get("session").user.id
      return c.json(
        {
          export: await sendToMoneybird(
            userId,
            await ownedMessage(await viewerOf(c), c.req.param("id")),
            body
          ),
        },
        200,
        noStore
      )
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.post(
  "/accounts/:id/conversation/moneybird",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, moneybirdBody)
    try {
      const conversation = await conversationOf(c)
      if (!body || !conversation)
        return c.json({ error: msg(c, "invalidRequest") }, 400)
      return c.json(
        {
          export: await sendToMoneybird(
            c.get("session").user.id,
            conversation,
            body
          ),
        },
        200,
        noStore
      )
    } catch (error) {
      return failure(c, error)
    }
  }
)

// Called until `done`: each call deletes one page for good.
mailRoutes.post(
  "/accounts/:id/trash/empty",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    try {
      return c.json(
        await emptyTrash(await viewerOf(c), c.req.param("id")),
        200,
        noStore
      )
    } catch (error) {
      return failure(c, error)
    }
  }
)

const uploadBody = z.object({
  name: z.string().min(1).max(255),
  contentType: z.string().max(200),
  size: z.number().int().min(0).max(MAX_ATTACHMENTS_BYTES),
})

mailRoutes.post("/uploads", requireTrustedOrigin, requireSession, async (c) => {
  const body = await readBody(c, uploadBody)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  try {
    return c.json(
      await createUpload(c.get("session").user.id, body),
      200,
      noStore
    )
  } catch (error) {
    return failure(c, error)
  }
})

// Raw bytes, one chunk per request, so no request comes near Vercel's 4.5 MB limit.
mailRoutes.put(
  "/uploads/:id/chunks/:index",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const index = Number(c.req.param("index"))
    if (!Number.isInteger(index))
      return c.json({ error: msg(c, "invalidRequest") }, 400)
    try {
      const bytes = new Uint8Array(await c.req.arrayBuffer())
      if (bytes.length > UPLOAD_CHUNK_BYTES)
        return c.json({ error: msg(c, "requestTooLarge") }, 413)
      await putChunk(c.get("session").user.id, c.req.param("id"), index, bytes)
      return c.json({ ok: true }, 200, noStore)
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.delete(
  "/uploads/:id",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    await deleteUploads(c.get("session").user.id, [c.req.param("id")])
    return c.json({ ok: true }, 200, noStore)
  }
)

// The iPhone and iPad app: where Apple delivers this install's notifications.
const pushToken = z.string().regex(/^[0-9a-f]{32,200}$/i)
const pushDeviceBody = z.object({
  token: pushToken,
  environment: z.enum(PUSH_ENVIRONMENTS),
})

mailRoutes.post(
  "/push/devices",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, pushDeviceBody)
    if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
    await registerDevice(
      c.get("session").user.id,
      { token: body.token.toLowerCase(), environment: body.environment },
      c.req.header("accept-language")
    )
    // `enabled` false: remembered, but this server has no push key yet.
    return c.json({ ok: true, enabled: pushEnabled() }, 200, noStore)
  }
)

mailRoutes.delete(
  "/push/devices/:token",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const token = pushToken.safeParse(c.req.param("token"))
    if (!token.success) return c.json({ error: msg(c, "invalidRequest") }, 400)
    await forgetDevice(c.get("session").user.id, token.data.toLowerCase())
    return c.json({ ok: true }, 200, noStore)
  }
)

mailRoutes.get("/realtime", requireSession, async (c) => {
  if (!realtimeEnabled())
    return c.json({ error: msg(c, "realtimeUnavailable") }, 503)
  return c.json(
    await sealChannel(mailChannel(c.get("session").user.id)),
    200,
    noStore
  )
})

// Microsoft needs an answer within 3 seconds, so the work happens after responding.
mailRoutes.post("/webhook/outlook", async (c) => {
  const validationToken = c.req.query("validationToken")
  if (validationToken) return c.text(validationToken)
  const body: unknown = await c.req.json().catch(() => null)
  defer(() => handleOutlookNotifications(body))
  return c.body(null, 202)
})

mailRoutes.post("/webhook/gmail", async (c) => {
  if (!authorizeGmailWebhook(c.req.query("token"))) return c.body(null, 401)
  const body: unknown = await c.req.json().catch(() => null)
  defer(() => handleGmailNotification(body))
  return c.body(null, 204)
})

mailRoutes.get("/cron/watches", async (c) => {
  if (!authorizeCron(c.req.header("authorization"))) return c.body(null, 401)
  const dropped = await dropOldUploads()
  // Daily housekeeping for the todo app rides along on this cron.
  const droppedAttachments = await dropIncompleteAttachments()
  const overdue = await catchUp()
  return c.json(
    {
      ...(await renewWatches()),
      droppedUploads: dropped,
      droppedAttachments,
      overdue,
    },
    200,
    noStore
  )
})

mailRoutes.patch(
  "/accounts/:id",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, accountBody)
    if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
    try {
      await updateAccountSettings(await viewerOf(c), c.req.param("id"), body)
      return c.json({ ok: true }, 200, noStore)
    } catch (error) {
      return failure(c, error)
    }
  }
)

// Splits an address (a group, a distribution list, an alias) off a mailbox, to show its mail on its own.
const splitBody = z.object({ email: z.string().min(3).max(320) })
mailRoutes.post(
  "/accounts/:id/splits",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    const body = await readBody(c, splitBody)
    if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
    try {
      const { split, users } = await createSplit(
        await viewerOf(c),
        c.req.param("id"),
        body.email
      )
      // Everyone who has the mailbox sees the new address, in every window.
      defer(async () => {
        for (const userId of users) await notifyMailChanged(userId)
      })
      return c.json({ ok: true, accountId: split.id }, 200, noStore)
    } catch (error) {
      return failure(c, error)
    }
  }
)

mailRoutes.delete(
  "/accounts/:id",
  requireTrustedOrigin,
  requireSession,
  async (c) => {
    try {
      await disconnectAccount(await viewerOf(c), c.req.param("id"))
      return c.json({ ok: true }, 200, noStore)
    } catch (error) {
      return failure(c, error)
    }
  }
)
