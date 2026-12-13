import { randomUUID } from "node:crypto"
import { getDb, Prisma, type MailAccount, type MailConnection } from "@even/db"
import { createGmailProvider } from "@even/mail-core/gmail"
import { createOutlookProvider } from "@even/mail-core/outlook"
import {
  ReauthRequiredError,
  type MailboxOptions,
  type MailIdentity,
  type MailProvider,
  type SharedMailboxCheck,
  type TokenSet,
} from "@even/mail-core/provider"
import { normalizeAddress } from "@even/mail-core/split"
import {
  createOAuthState,
  hashState,
  openToken,
  parseTokenKey,
  sealToken,
} from "@even/mail-core/secrets"
import {
  firstFreeColor,
  type InboxSummary,
  type MailAccountView,
  type MailProviderId,
} from "@even/mail-core/types"
import { mailEmails, sendEmail } from "@even/email"
import { defer } from "../lib/defer"
import { env } from "../env"

export class MailNotConfiguredError extends Error {}
export class MailAccountNotFoundError extends Error {}
export class ConnectExpiredError extends Error {}
/** The address can't be added as a shared mailbox: it is a group, or this sign-in may not open it. */
export class SharedMailboxError extends Error {
  constructor(readonly reason: Exclude<SharedMailboxCheck, "ok">) {
    super(reason)
  }
}
/** Not an address that can be split off this mailbox. */
export class InvalidSplitError extends Error {}

const STATE_TTL_MS = 10 * 60 * 1000
/** Refresh slightly early so a token cannot expire mid-request. */
const EXPIRY_MARGIN_MS = 60 * 1000

function credentials(provider: MailProviderId) {
  const prefix = provider === "gmail" ? "GOOGLE_MAIL" : "MICROSOFT_MAIL"
  const clientId = process.env[`${prefix}_CLIENT_ID`]
  const clientSecret = process.env[`${prefix}_CLIENT_SECRET`]
  if (!clientId || !clientSecret) throw new MailNotConfiguredError(provider)
  return { clientId, clientSecret }
}

function providerFor(
  id: MailProviderId,
  options?: MailboxOptions
): MailProvider {
  return id === "gmail"
    ? createGmailProvider(credentials(id))
    : createOutlookProvider(credentials(id), options)
}

export function tokenKey() {
  const hex = process.env.MAIL_TOKEN_KEY
  if (!hex) throw new MailNotConfiguredError("MAIL_TOKEN_KEY")
  return parseTokenKey(hex)
}

const redirectUri = (provider: MailProviderId) =>
  `${env.apiUrl}/api/mail/callback/${provider}`
const stateContext = (userId: string, provider: MailProviderId) =>
  `state:${userId}:${provider}`
const tokenContext = (
  account: Pick<MailAccount, "sealedFor" | "provider" | "providerAccountId">,
  kind: "access" | "refresh"
) =>
  `${kind}:${account.sealedFor}:${account.provider}:${account.providerAccountId}`

/**
 * Who is looking at mail, and within which organization. A mailbox shows for
 * them only when they connected it in that organization.
 */
export type MailViewer = { userId: string; organizationId: string }

const connectionOf = (viewer: MailViewer) => ({
  userId: viewer.userId,
  organizationId: viewer.organizationId,
})

function toView({
  account,
  ...connection
}: MailConnection & {
  account: MailAccount & { parent: MailAccount | null }
}): MailAccountView {
  return {
    id: account.id,
    provider: account.provider,
    email: account.email,
    displayName: account.displayName,
    // A split-off address works for as long as the mailbox it comes from does.
    status: account.parent?.status ?? account.status,
    kind: account.parentId ? "split" : account.mailbox ? "shared" : "own",
    parentId: account.parentId,
    color: connection.color,
    signatures: {
      newId: connection.signatureNewId,
      replyId: connection.signatureReplyId,
    },
    notify: connection.notify,
    createdAt: connection.createdAt.toISOString(),
  }
}

export async function listAccounts(
  viewer: MailViewer
): Promise<MailAccountView[]> {
  const connections = await getDb().mailConnection.findMany({
    where: connectionOf(viewer),
    include: { account: { include: { parent: true } } },
    orderBy: { createdAt: "asc" },
  })
  return connections.map(toView)
}

/** The mailboxes the viewer sees, optionally only the active ones. */
export async function visibleAccounts(
  viewer: MailViewer,
  options?: { active?: boolean }
) {
  const connections = await getDb().mailConnection.findMany({
    where: {
      ...connectionOf(viewer),
      ...(options?.active && { account: { status: "active" } }),
    },
    include: { account: true },
    orderBy: { createdAt: "asc" },
  })
  return connections.map((connection) => connection.account)
}

/**
 * Without the split-off addresses whose mailbox is in the list too: what the
 * provider answers for the mailbox (search hits, drafts) already covers them.
 */
export function withoutSplits(accounts: MailAccount[]) {
  const visible = new Set(accounts.map((account) => account.id))
  return accounts.filter(
    (account) => !account.parentId || !visible.has(account.parentId)
  )
}

/** The ids of the mailboxes the viewer sees, for filtering what is stored about them. */
export async function visibleAccountIds(viewer: MailViewer) {
  const connections = await getDb().mailConnection.findMany({
    where: connectionOf(viewer),
    select: { accountId: true },
  })
  return connections.map((connection) => connection.accountId)
}

/** Everyone who has a mailbox in their list, in any organization: who hears that it changed. */
export async function connectedUsers(accountId: string) {
  const rows = await getDb().mailConnection.findMany({
    where: { accountId },
    distinct: ["userId"],
    select: { userId: true },
  })
  return rows.map((row) => row.userId)
}

/** Who wants a notification for new mail in this mailbox. */
export async function listeningUsers(accountId: string) {
  const rows = await getDb().mailConnection.findMany({
    where: { accountId, notify: true },
    distinct: ["userId"],
    select: { userId: true },
  })
  return rows.map((row) => row.userId)
}

/**
 * Where a connect flow may send the browser back to, besides the mail app.
 * "plan" is Even plannen, which also asks for the mailbox's calendars.
 * "ios" is the iPhone app: its browser sheet has no session of ours, so the
 * provider's answer is handed to the app, which finishes with its own token.
 */
/** Where a connect flow ends: a page of the web app, or the iPhone app ("ios-plan": with its calendars). */
export type ConnectReturn = "welcome" | "plan" | "ios" | "ios-plan"

const isConnectReturn = (value: unknown): value is ConnectReturn =>
  value === "welcome" ||
  value === "plan" ||
  value === "ios" ||
  value === "ios-plan"

/** Connected from Even plannen: the mailbox's calendars are asked for, and linked. */
const asksCalendar = (returnTo: string | null | undefined) =>
  returnTo === "plan" || returnTo === "ios-plan"

/**
 * Starts a connect flow and returns the provider URL to send the browser to.
 * `shared` is the address of a shared mailbox to add: the person signs in as
 * themselves, and the mailbox shared with them is what gets connected.
 */
export async function startConnect(
  viewer: MailViewer,
  providerId: MailProviderId,
  returnTo?: ConnectReturn,
  shared?: string
) {
  const { userId } = viewer
  const provider = providerFor(providerId)
  const sharedMailbox = shared === undefined ? null : normalizeAddress(shared)
  if (shared !== undefined && (!sharedMailbox || !provider.checkSharedMailbox))
    throw new SharedMailboxError("denied")
  const key = tokenKey()
  const { state, codeVerifier, codeChallenge } = createOAuthState()
  const db = getDb()
  await db.mailOauthState.deleteMany({
    where: { expiresAt: { lt: new Date() } },
  })
  await db.mailOauthState.create({
    data: {
      id: hashState(state),
      userId,
      organizationId: viewer.organizationId,
      provider: providerId,
      codeVerifier: sealToken(
        codeVerifier,
        key,
        stateContext(userId, providerId)
      ),
      returnTo: returnTo ?? null,
      sharedMailbox,
      expiresAt: new Date(Date.now() + STATE_TTL_MS),
    },
  })
  return provider.authorizationUrl({
    state,
    codeChallenge,
    redirectUri: redirectUri(providerId),
    calendar: asksCalendar(returnTo),
    shared: Boolean(sharedMailbox),
  })
}

/** Where the browser goes back to for a connect flow under way; read before it is finished. */
export async function connectReturn(
  state: string
): Promise<ConnectReturn | null> {
  const pending = await getDb().mailOauthState.findUnique({
    where: { id: hashState(state) },
    select: { returnTo: true },
  })
  return isConnectReturn(pending?.returnTo) ? pending.returnTo : null
}

/** The link an organization's admin opens to approve Even mailen for everyone in it. */
export function outlookAdminConsentUrl() {
  return (
    providerFor("outlook").adminConsentUrl?.({
      redirectUri: redirectUri("outlook"),
    }) ?? null
  )
}

/**
 * Finishes a connect flow. The state only works once, for the user who started it.
 * A mailbox already connected elsewhere (another account or organization) is not
 * made again: this connection joins it, its synced mail and its sync.
 * `personalOrganization` is for flows started before organizations had mail.
 */
export async function finishConnect(
  userId: string,
  providerId: MailProviderId,
  state: string,
  code: string,
  personalOrganization: () => Promise<string>
) {
  const provider = providerFor(providerId)
  const key = tokenKey()
  const db = getDb()
  const id = hashState(state)
  const pending = await db.mailOauthState.findFirst({
    where: { id, userId, provider: providerId, expiresAt: { gt: new Date() } },
  })
  if (!pending) throw new ConnectExpiredError()
  const { count } = await db.mailOauthState.deleteMany({ where: { id } })
  if (count !== 1) throw new ConnectExpiredError()

  const tokens = await provider.exchangeCode({
    code,
    codeVerifier: openToken(
      pending.codeVerifier,
      key,
      stateContext(userId, providerId)
    ),
    redirectUri: redirectUri(providerId),
    calendar: asksCalendar(pending.returnTo),
    shared: Boolean(pending.sharedMailbox),
  })
  const signedIn = await provider.identity(tokens.accessToken)
  // Asked for their own address as a shared mailbox: that is simply their mailbox.
  const shared =
    pending.sharedMailbox &&
    pending.sharedMailbox !== signedIn.email.toLowerCase()
      ? pending.sharedMailbox
      : null
  if (shared) {
    const check =
      (await provider.checkSharedMailbox?.(tokens.accessToken, shared)) ??
      "denied"
    if (check !== "ok") throw new SharedMailboxError(check)
  }
  // A shared mailbox is known by its address: this sign-in can't read who it is in the directory.
  const identity: MailIdentity = shared
    ? {
        providerAccountId: `shared:${shared}`,
        email: shared,
        displayName: null,
      }
    : signedIn
  const organizationId =
    pending.organizationId ?? (await personalOrganization())
  const member = await db.member.findUnique({
    where: { organizationId_userId: { organizationId, userId } },
    select: { id: true },
  })
  if (!member) throw new ConnectExpiredError()

  const where = {
    provider: providerId,
    providerAccountId: identity.providerAccountId,
  }
  const existing = await db.mailAccount.findUnique({
    where: { provider_providerAccountId: where },
  })
  // Tokens stay sealed for whoever connected the mailbox first.
  const sealing = { ...where, sealedFor: existing?.sealedFor ?? userId }
  const refreshToken = tokens.refreshToken
    ? sealToken(tokens.refreshToken, key, tokenContext(sealing, "refresh"))
    : existing?.refreshToken
  if (!refreshToken) throw new Error("Provider returned no refresh token")

  const fields = {
    email: identity.email,
    displayName: identity.displayName,
    mailbox: shared,
    accessToken: sealToken(
      tokens.accessToken,
      key,
      tokenContext(sealing, "access")
    ),
    refreshToken,
    accessTokenExpiresAt: tokens.expiresAt,
    scope: tokens.scope,
    status: "active" as const,
  }
  const account = await db.mailAccount.upsert({
    where: { provider_providerAccountId: where },
    create: { id: randomUUID(), ...sealing, ...fields },
    update: fields,
  })
  await connect(account.id, userId, organizationId)
  // Connected from Even plannen to show its calendars: that is the choice to link them.
  if (asksCalendar(pending.returnTo) && !shared)
    await db.mailConnection.updateMany({
      where: { accountId: account.id, userId, organizationId },
      data: { calendar: true },
    })
  // Addresses split off this mailbox come along: without them their mail would be nowhere in this list.
  const splits = await db.mailAccount.findMany({
    where: { parentId: account.id },
    select: { id: true },
  })
  for (const split of splits) await connect(split.id, userId, organizationId)
  return {
    account,
    organizationId,
    alreadySynced: Boolean(existing?.syncCursor),
  }
}

/** Puts a mailbox in someone's list in an organization, in a color not yet used there. */
async function connect(
  accountId: string,
  userId: string,
  organizationId: string
) {
  const db = getDb()
  const others = await db.mailConnection.findMany({
    where: { userId, organizationId },
    select: { accountId: true, color: true },
  })
  if (others.some((connection) => connection.accountId === accountId)) return
  await db.mailConnection.upsert({
    where: {
      accountId_userId_organizationId: { accountId, userId, organizationId },
    },
    create: {
      id: randomUUID(),
      accountId,
      userId,
      organizationId,
      color: firstFreeColor(others.map((connection) => connection.color)),
    },
    update: {},
  })
}

/** A message's id is derived from its mailbox, so moving it to another gives it that mailbox's id. */
const movedId = (accountId: string) =>
  Prisma.sql`rtrim(translate(encode(sha256(convert_to(${accountId} || ':' || provider_message_id, 'UTF8')), 'base64'), '+/', '-_'), '=')`

/**
 * Splits an address off a mailbox: mail that came in on it (a group, a
 * distribution list, an alias) leaves the mailbox's own list and shows as a
 * mailbox of its own, for everyone who has the mailbox. Nothing changes at the
 * provider; the mail stays where it is there.
 */
export async function createSplit(
  viewer: MailViewer,
  accountId: string,
  email: string
) {
  const parent = await ownedAccount(viewer, accountId)
  const address = normalizeAddress(email)
  if (!address || parent.parentId || address === parent.email.toLowerCase())
    throw new InvalidSplitError()
  const db = getDb()
  const where = {
    provider: parent.provider,
    providerAccountId: `split:${parent.id}:${address}`,
  }
  const split = await db.mailAccount.upsert({
    where: { provider_providerAccountId: where },
    create: {
      id: randomUUID(),
      ...where,
      sealedFor: parent.sealedFor,
      email: address,
      parentId: parent.id,
      // It has no sign-in of its own: every call goes through the mailbox it was split from.
      accessToken: "",
      refreshToken: "",
      accessTokenExpiresAt: new Date(0),
      scope: "",
    },
    update: {},
  })
  const holders = await db.mailConnection.findMany({
    where: { accountId: parent.id },
    select: { userId: true, organizationId: true },
  })
  for (const holder of holders)
    await connect(split.id, holder.userId, holder.organizationId)
  const own = parent.email.toLowerCase()
  // What is synced already moves over now; the sync sorts new mail as it arrives.
  await db.$executeRaw`
    UPDATE mail_messages SET account_id = ${split.id}, id = ${movedId(split.id)}
    WHERE account_id = ${parent.id} AND (
      lower(from_email) = ${address}
      OR (
        lower(coalesce(from_email, '')) <> ${own}
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(to_addresses) recipient WHERE lower(recipient->>'email') = ${address})
        AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(to_addresses) recipient WHERE lower(recipient->>'email') = ${own})
      )
    )
  `
  return { split, users: [...new Set(holders.map((holder) => holder.userId))] }
}

/**
 * Removes a mailbox nobody has in their list any more. True when it went.
 * A split-off address first hands its mail back to the mailbox it came from.
 */
async function dropUnconnected(account: MailAccount) {
  const db = getDb()
  if (!account.parentId) {
    const { count } = await db.mailAccount.deleteMany({
      where: { id: account.id, connections: { none: {} } },
    })
    return count === 1
  }
  const unconnected = Prisma.sql`NOT EXISTS (SELECT 1 FROM mail_connections WHERE account_id = ${account.id})`
  const [, , { count }] = await db.$transaction([
    db.$executeRaw`
      DELETE FROM mail_messages kept USING mail_messages moving
      WHERE kept.account_id = ${account.parentId} AND moving.account_id = ${account.id}
        AND kept.provider_message_id = moving.provider_message_id AND ${unconnected}
    `,
    db.$executeRaw`
      UPDATE mail_messages SET account_id = ${account.parentId}, id = ${movedId(account.parentId)}
      WHERE account_id = ${account.id} AND ${unconnected}
    `,
    db.mailAccount.deleteMany({
      where: { id: account.id, connections: { none: {} } },
    }),
  ])
  return count === 1
}

async function storeRefreshed(
  account: MailAccount,
  tokens: TokenSet,
  key: Buffer
) {
  const data = {
    accessToken: sealToken(
      tokens.accessToken,
      key,
      tokenContext(account, "access")
    ),
    accessTokenExpiresAt: tokens.expiresAt,
    // Microsoft rotates refresh tokens; Google keeps the existing one valid.
    ...(tokens.refreshToken && {
      refreshToken: sealToken(
        tokens.refreshToken,
        key,
        tokenContext(account, "refresh")
      ),
    }),
  }
  await getDb().mailAccount.update({ where: { id: account.id }, data })
  return data
}

/** Refreshes under way, per account: calls side by side share one instead of each refreshing. */
const refreshing = new Map<
  string,
  Promise<{ accessToken: string; stored: Partial<MailAccount> }>
>()

async function validAccessToken(
  account: MailAccount,
  provider: MailProvider,
  key: Buffer
) {
  if (account.accessTokenExpiresAt.getTime() - Date.now() > EXPIRY_MARGIN_MS)
    return openToken(account.accessToken, key, tokenContext(account, "access"))
  let pending = refreshing.get(account.id)
  if (!pending) {
    pending = (async () => {
      const tokens = await provider.refresh(
        openToken(account.refreshToken, key, tokenContext(account, "refresh")),
        account.scope
      )
      return {
        accessToken: tokens.accessToken,
        stored: await storeRefreshed(account, tokens, key),
      }
    })().finally(() => refreshing.delete(account.id))
    refreshing.set(account.id, pending)
  }
  const { accessToken, stored } = await pending
  // The caller may use this account again: it then has the new token, not the spent one.
  Object.assign(account, stored)
  return accessToken
}

/**
 * Runs a provider call with a valid token. A lost grant flips the account to
 * reauth_required so every client can offer "connect again".
 */
export async function withAccessToken<T>(
  account: MailAccount,
  call: (provider: MailProvider, accessToken: string) => Promise<T>
) {
  // A split-off address has no sign-in of its own: its mail lives in the mailbox it was split from.
  const holder = account.parentId
    ? await getDb().mailAccount.findUnique({ where: { id: account.parentId } })
    : account
  if (!holder) throw new MailAccountNotFoundError()
  if (holder.status === "reauth_required")
    throw new ReauthRequiredError("Already marked")
  const provider = providerFor(holder.provider, {
    mailbox: holder.mailbox,
    sendAs: account.parentId ? account.email : null,
  })
  try {
    return await call(
      provider,
      await validAccessToken(holder, provider, tokenKey())
    )
  } catch (error) {
    if (error instanceof ReauthRequiredError) {
      const { count } = await getDb().mailAccount.updateMany({
        where: { id: holder.id, status: "active" },
        data: { status: "reauth_required" },
      })
      // Only the call that flipped it writes: mail stops arriving, and nobody may be looking.
      if (count === 1) defer(() => tellOwnerToReconnect(holder))
    }
    throw error
  }
}

async function tellOwnerToReconnect(account: MailAccount) {
  const owners = await getDb().user.findMany({
    where: { id: { in: await connectedUsers(account.id) } },
    select: { email: true },
  })
  for (const owner of owners)
    await sendEmail(
      mailEmails.reconnect({
        to: owner.email,
        mailbox: account.email,
        url: `${env.mailWebUrl}/?settings=mailboxes`,
      })
    )
}

/** A mailbox the viewer has in their list in this organization. */
export async function ownedAccount(viewer: MailViewer, id: string) {
  const connection = await getDb().mailConnection.findFirst({
    where: { accountId: id, ...connectionOf(viewer) },
    include: { account: true },
  })
  if (!connection) throw new MailAccountNotFoundError()
  return connection.account
}

export class MailSignatureNotFoundError extends Error {}

export type AccountSettings = {
  color?: number
  signatureNewId?: string | null
  signatureReplyId?: string | null
  notify?: boolean
}

export async function updateAccountSettings(
  viewer: MailViewer,
  id: string,
  settings: AccountSettings
) {
  const { userId } = viewer
  const account = await ownedAccount(viewer, id)
  const db = getDb()
  const chosen = [settings.signatureNewId, settings.signatureReplyId].filter(
    (value) => typeof value === "string"
  )
  // A mailbox may only point at its owner's signatures.
  if (chosen.length > 0) {
    const owned = await db.mailSignature.count({
      where: { userId, id: { in: chosen } },
    })
    if (owned !== new Set(chosen).size) throw new MailSignatureNotFoundError()
  }
  const { notify, ...here } = settings
  if (Object.keys(here).length > 0)
    await db.mailConnection.updateMany({
      where: { accountId: account.id, ...connectionOf(viewer) },
      data: here,
    })
  // A phone rings once per mailbox, whichever organization it shows in, so this holds in all of them.
  if (notify !== undefined)
    await db.mailConnection.updateMany({
      where: { accountId: account.id, userId },
      data: { notify },
    })
}

export async function readInboxSummary(
  viewer: MailViewer,
  id: string
): Promise<InboxSummary> {
  const account = await ownedAccount(viewer, id)
  if (!account.parentId)
    return withAccessToken(account, (provider, token) =>
      provider.inboxSummary(token)
    )
  // The provider only counts the whole mailbox; a split-off address counts what is synced of it.
  const inbox = { accountId: account.id, folder: "inbox" as const }
  const db = getDb()
  const [total, unread] = await Promise.all([
    db.mailMessage.count({ where: inbox }),
    db.mailMessage.count({ where: { ...inbox, isRead: false } }),
  ])
  return { total, unread }
}

/**
 * Takes the mailbox out of the viewer's list here. Only when nobody else has it,
 * in any account or organization, does the mailbox itself go: its synced mail at
 * once, and the grant at the provider afterwards.
 */
export async function disconnectAccount(viewer: MailViewer, id: string) {
  const account = await ownedAccount(viewer, id)
  const db = getDb()
  await db.mailConnection.deleteMany({
    where: { accountId: account.id, ...connectionOf(viewer) },
  })
  // Without the mailbox itself in this list, its split-off addresses have nothing to show from.
  const splits = await db.mailAccount.findMany({
    where: { parentId: account.id },
  })
  for (const split of splits) {
    await db.mailConnection.deleteMany({
      where: { accountId: split.id, ...connectionOf(viewer) },
    })
    await dropUnconnected(split)
  }
  if (await dropUnconnected(account)) defer(() => letGo(account))
}

/**
 * Mailboxes left without anyone, after an account or organization was deleted
 * (their connections go with it): removed, and the grant revoked at the provider.
 */
export async function dropUnconnectedMailboxes() {
  const db = getDb()
  // Split-off addresses first: they hand their mail back before their mailbox may go.
  const orphans = await db.mailAccount.findMany({
    where: { connections: { none: {} } },
    orderBy: { parentId: { sort: "desc", nulls: "last" } },
  })
  for (const account of orphans) {
    // A mailbox someone still reads a split-off address of stays, to keep that address filled.
    if (
      !account.parentId &&
      (await db.mailConnection.count({
        where: { account: { parentId: account.id } },
      })) > 0
    )
      continue
    if (await dropUnconnected(account))
      await letGo(account).catch((error) =>
        console.error("Letting go of a mailbox failed", error)
      )
  }
  return orphans.length
}

async function letGo(account: MailAccount) {
  // A split-off address never had a grant of its own.
  if (account.parentId) return
  const provider = providerFor(account.provider)
  const refreshToken = openToken(
    account.refreshToken,
    tokenKey(),
    tokenContext(account, "refresh")
  )
  if (provider.unwatch && account.watchId) {
    const { accessToken } = await provider.refresh(refreshToken)
    await provider.unwatch(accessToken, account.watchId)
  }
  await provider.revoke?.(refreshToken)
}
