import { searchOutlook } from "./outlook-search"
import { deleteOutlookDraft, getOutlookDraft, listOutlookDrafts, saveOutlookDraft, sendOutlookDraft } from "./outlook-drafts"
import { getJson, requestTokens, sendJson } from "./http"
import { readOutlookAttachment, readOutlookInvite, readOutlookThread } from "./outlook-read"
import { emptyOutlookTrash, applyOutlookThreadAction, forwardOutlook, replyOutlook, sendOutlook } from "./outlook-send"
import { GRAPH_BASE, graphBox, syncOutlookPage } from "./outlook-sync"
import { hasCalendarScope, OUTLOOK_CALENDAR_SCOPE } from "./calendar-types"
import { ProviderError, type MailboxOptions, type MailProvider, type ProviderCredentials } from "./provider"

/** Graph allows just under 7 days for mail; a day's slack survives a missed renewal. */
const WATCH_MS = 6 * 24 * 60 * 60 * 1000

// "common" accepts both work/school and personal Microsoft accounts.
const OAUTH_BASE = "https://login.microsoftonline.com/common/oauth2/v2.0"

const SCOPES = ["offline_access", "openid", "profile", "email", "User.Read", "Mail.ReadWrite", "Mail.Send"]
/** For mailboxes shared with the person signing in; asked for only when one is added. */
const SHARED_SCOPES = ["Mail.ReadWrite.Shared", "Mail.Send.Shared"]

const hasSharedScope = (granted: string) => /(^|\s)Mail\.ReadWrite\.Shared(\s|$)/i.test(granted)

/**
 * `options` binds the provider to a mailbox other than the signed-in person's
 * own: a shared mailbox, or an address mail is sent as.
 */
export function createOutlookProvider(
  { clientId, clientSecret }: ProviderCredentials,
  options?: MailboxOptions
): MailProvider {
  const scope = SCOPES.join(" ")
  const box = graphBox(options)
  const shared = Boolean(options?.mailbox)
  // Calendars are asked for only from Even plannen, shared mailboxes only when one is added:
  // an organization that approved mail alone keeps connecting mail.
  const scopeFor = (extra: { calendar?: boolean; shared?: boolean }) =>
    [scope, ...(extra.calendar ? [OUTLOOK_CALENDAR_SCOPE] : []), ...(extra.shared ? SHARED_SCOPES : [])].join(" ")

  return {
    id: "outlook",

    authorizationUrl({ state, codeChallenge, redirectUri, calendar, shared }) {
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        response_mode: "query",
        scope: scopeFor({ calendar, shared }),
        // Without this a signed-in browser silently reuses the same account.
        prompt: "select_account",
        state,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
      })
      return `${OAUTH_BASE}/authorize?${params}`
    },

    adminConsentUrl({ redirectUri }) {
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        // Exactly what a mailbox asks for, so one approval covers every colleague.
        scope: [...SCOPES, OUTLOOK_CALENDAR_SCOPE, ...SHARED_SCOPES]
          .filter((name) => name.includes("."))
          .map((name) => `https://graph.microsoft.com/${name}`)
          .join(" "),
        state: "admin",
      })
      return `https://login.microsoftonline.com/organizations/v2.0/adminconsent?${params}`
    },

    exchangeCode({ code, codeVerifier, redirectUri, calendar, shared }) {
      return requestTokens(`${OAUTH_BASE}/token`, {
        grant_type: "authorization_code",
        client_id: clientId,
        client_secret: clientSecret,
        scope: scopeFor({ calendar, shared }),
        code,
        code_verifier: codeVerifier,
        redirect_uri: redirectUri,
      })
    },

    refresh(refreshToken, granted) {
      return requestTokens(`${OAUTH_BASE}/token`, {
        grant_type: "refresh_token",
        client_id: clientId,
        client_secret: clientSecret,
        scope: scopeFor({
          calendar: hasCalendarScope("outlook", granted ?? ""),
          shared: hasSharedScope(granted ?? ""),
        }),
        refresh_token: refreshToken,
      })
    },

    async identity(accessToken) {
      const me = await getJson<{
        id?: string
        displayName?: string | null
        mail?: string | null
        userPrincipalName?: string | null
      }>(`${GRAPH_BASE}/me?$select=id,displayName,mail,userPrincipalName`, accessToken)
      // Personal accounts often have no `mail`; their sign-in name is the address.
      const email = me.mail ?? me.userPrincipalName
      if (!me.id || !email) throw new ProviderError("Microsoft profile is incomplete")
      return { providerAccountId: me.id, email, displayName: me.displayName ?? null }
    },

    async checkSharedMailbox(accessToken, address) {
      try {
        await getJson(`${graphBox({ mailbox: address }).root}/mailFolders/inbox?$select=id`, accessToken)
        return "ok"
      } catch (error) {
        if (!(error instanceof ProviderError) || ![400, 403, 404].includes(error.status ?? 0)) throw error
        // A group or distribution list has no mailbox to open: its mail lands in its members' own inboxes.
        return /group/i.test(error.code ?? "") ? "group" : "denied"
      }
    },

    async inboxSummary(accessToken) {
      const inbox = await getJson<{ totalItemCount?: number; unreadItemCount?: number }>(
        `${box.root}/mailFolders/inbox?$select=totalItemCount,unreadItemCount`,
        accessToken
      )
      return { total: inbox.totalItemCount ?? 0, unread: inbox.unreadItemCount ?? 0 }
    },

    syncPage: (accessToken, input) => syncOutlookPage(accessToken, input, box),

    getThread: (accessToken, threadId, options) => readOutlookThread(accessToken, threadId, options, box),

    applyThreadAction: (accessToken, input) => applyOutlookThreadAction(accessToken, input, box),

    emptyTrash: (accessToken) => emptyOutlookTrash(accessToken, box),

    send: (accessToken, input) => sendOutlook(accessToken, input, box),

    reply: (accessToken, input) => replyOutlook(accessToken, input, box),

    forward: (accessToken, input) => forwardOutlook(accessToken, input, box),

    search: (accessToken, query) => searchOutlook(accessToken, query, box),

    listDrafts: (accessToken) => listOutlookDrafts(accessToken, box),

    getDraft: (accessToken, draftId) => getOutlookDraft(accessToken, draftId, box),

    saveDraft: (accessToken, input) => saveOutlookDraft(accessToken, input, box),

    sendDraft: (accessToken, draftId) => sendOutlookDraft(accessToken, draftId, box),

    deleteDraft: (accessToken, draftId) => deleteOutlookDraft(accessToken, draftId, box),

    getAttachment: (accessToken, input) => readOutlookAttachment(accessToken, input, box),

    getInvite: (accessToken, messageId, timeZone) => readOutlookInvite(accessToken, messageId, timeZone, box),

    async watch(accessToken, { webhookUrl, clientState, existingId }) {
      const expiresAt = new Date(Date.now() + WATCH_MS)
      // Graph only notifies about the signed-in person's own mailbox; a shared one is polled.
      if (shared) return { id: null, expiresAt }
      const expirationDateTime = expiresAt.toISOString()
      if (existingId) {
        try {
          await sendJson(
            "PATCH",
            `${GRAPH_BASE}/subscriptions/${encodeURIComponent(existingId)}`,
            accessToken,
            { expirationDateTime }
          )
          return { id: existingId, expiresAt }
        } catch (error) {
          // Expired or removed at Microsoft's side: create a new one below.
          if (!(error instanceof ProviderError && error.status === 404)) throw error
        }
      }
      const response = await sendJson("POST", `${GRAPH_BASE}/subscriptions`, accessToken, {
        changeType: "created,updated,deleted",
        notificationUrl: webhookUrl,
        // Every folder is synced, so every folder's changes matter.
        resource: "me/messages",
        expirationDateTime,
        clientState,
      })
      const created = (await response.json()) as { id?: string }
      if (!created.id) throw new ProviderError("Graph subscription has no id")
      return { id: created.id, expiresAt }
    },

    async unwatch(accessToken, watchId) {
      const url = `${GRAPH_BASE}/subscriptions/${encodeURIComponent(watchId)}`
      const response = await fetch(url, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok && response.status !== 404)
        throw new ProviderError(`Graph unwatch answered ${response.status}`)
    },
  }
}
