import "./lib/zod"
import { z } from "zod"
import type { LoginItem } from "@even/vault-core/items"
import { hostOf, matchLogin, safeToFill } from "@even/vault-core/match"
import { isProvider, ownHost, type ProviderKey } from "@even/vault-core/providers"
import { parseTotp, totpCode } from "@even/vault-core/totp"
import { CLIPBOARD_SECONDS } from "./lib/config"
import type { FillResult, FillValues } from "./lib/fill"
import { add, change, createPasskey, lockedVault, lockIfClosed, openEntries, OtherSiteError, refresh, SaveError, showApp, status, touch, usePasskey, type Entry } from "./lib/vault"
import type { PasskeyAnswer } from "./passkeys"

/**
 * The extension's background. It forgets the items when the app's vault closes,
 * clears the clipboard after a copied secret, and is the one place that decides
 * whether a login may go into a page.
 *
 * Who may ask what:
 * - the extension's own pages (the popup, and Even's bar in its frame) may ask for
 *   the logins of a tab's site and ask to fill one in;
 * - a site that asks for a passkey gets its answer from the app, after a button in
 *   Even's bar was pressed. Which site it is comes from the browser; the app checks
 *   that the passkey is that site's, and signs. The private key is never here;
 * - the content script in a web page is not trusted with anything: it may ask
 *   whether there is something to show (yes or no), and it is handed one login
 *   only after a button in an extension page was pressed, and only if the browser
 *   itself says the page asking is on that login's site. A page of that site that
 *   asks for the two-factor code right after gets the code of that same login, as
 *   part of the sign-in you pressed for. It may also report what
 *   you signed in with on its own page, or through which provider, so Even can
 *   offer to save it; that goes in, never out.
 */

/** What Even's bar shows of a login: never its password. */
export type PillItem = {
  id: string
  title: string
  username: string
  /** Signs in with this passkey, not by filling in. */
  credentialId?: string
  /** Signs in with this provider (Google, Apple), by the site's own button. */
  provider?: string
}
/** What the bar shows when the site asks for a passkey. */
export type PillPasskey =
  | { kind: "locked" }
  /** Whose passkey, for which site; where it can go, and which of those fits best (none: a new login). */
  | { kind: "create"; host: string; account: string; places: PillItem[]; place: string | null }
  /** The vault has one of this account already. */
  | { kind: "known"; host: string; account: string }
  | { kind: "get"; items: PillItem[] }
export type PasskeyUse = { ok: true } | { ok: false; reason: "locked" | "failed" | "gone" }
/** What the bar shows of a login it offers to save: never its password. */
export type PillOffer = { kind: "new" | "update"; host: string; username: string; /** Not a password, but the provider it was signed in with. */ provider?: string }

export type FillAnswer =
  | { ok: true; result: FillResult; codeCopied: boolean }
  | { ok: false; reason: "locked" | "other-site" | "not-secure" | "unreachable" }

/** From the extension's own pages. */
export type Message =
  | { type: "clipboard-copied" }
  /** Fill a login in; `tabId` from the popup, the bar's own tab otherwise. */
  | { type: "fill"; itemId: string; tabId?: number; submit: boolean; provider?: string }
  /** `code`: the page asks for a two-factor code, so only logins that have one. `through`: it only has buttons of providers. */
  | { type: "pill-items"; code: boolean; through: boolean }
  /** The bar of a locked vault asks for the app, to unlock it there. */
  | { type: "show-app" }
  /** What to show for the passkey the site asks for. `again`: ask the app now whether it was unlocked. */
  | { type: "pill-passkey"; again?: boolean }
  /** Make the passkey (in a login, or null: a new one), or sign in with one. */
  | { type: "passkey-use"; itemId: string | null; credentialId?: string }
  /** `known`: the site hears there is one already. Otherwise the browser's own passkeys take over. */
  | { type: "passkey-leave"; known: boolean }
  | { type: "offer-save" }
  | { type: "offer-dismiss" }
  | { type: "pill-resize"; height: number }
  | { type: "pill-close"; dismiss: boolean }

/** From the content script in a page. */
type PageMessage =
  /** What the page asks for: a sign-in, a two-factor code. `providers`: what it has buttons for. `settled`: it has been like this for a moment. */
  | { type: "page-check"; fields: boolean; code: boolean; providers: string[]; settled: boolean; passkey: string | null }
  /** The site asks for a passkey (passkeys.ts), or no longer does. */
  | { type: "passkey-ask"; question: unknown }
  | { type: "passkey-cancel"; id: string }
  /** What the page has fields for: no more than that is handed over. */
  | { type: "fill-request"; login: boolean; code: boolean }
  /** What was typed into a sign-in form on the page, as it was sent. */
  | { type: "page-submitted"; username: string; password: string }
  /** The page's button of a provider was pressed. */
  | { type: "page-provider"; provider: string }

/** What the content script gets back when it asks for the login it was told to expect. */
export type FillRequestAnswer =
  | FillValues
  | { failed: "locked" | "other-site" | "not-secure" }

/** Puts text on the clipboard, or with nothing given takes what was copied off it. */
async function writeClipboard(text = "") {
  try {
    if (!(await chrome.offscreen.hasDocument()))
      await chrome.offscreen.createDocument({
        url: "offscreen.html",
        reasons: [chrome.offscreen.Reason.CLIPBOARD],
        justification: "Copies a two-factor code, and takes a copied password off the clipboard after half a minute.",
      })
    await chrome.runtime.sendMessage({ type: "offscreen-write-clipboard", text })
  } finally {
    await chrome.offscreen.closeDocument().catch(() => {})
  }
}

const clearClipboardLater = () => chrome.alarms.create("clear-clipboard", { when: Date.now() + CLIPBOARD_SECONDS * 1000 })

/** The ways to sign in with a login, a line for each: its password, and the providers it has. */
const waysOf = (id: string, { title, username, password, signIns }: LoginItem): PillItem[] => [
  ...(password || !signIns.length ? [{ id, title, username }] : []),
  ...signIns.map(({ provider, account }) => ({ id, title, username: account || username, provider })),
]

/** The logins of an open vault that belong to this page, the exact site first. */
async function loginsFor(url: string | undefined) {
  const entries = url && safeToFill(url) ? await openEntries() : null
  if (!entries || !url) return []
  return entries
    .flatMap((entry) => {
      const fit = entry.item?.type === "login" ? matchLogin(entry.item.urls, url) : null
      return fit && entry.item?.type === "login" ? [{ id: entry.id, item: entry.item, fit }] : []
    })
    .sort((a, b) => Number(b.fit === "exact") - Number(a.fit === "exact") || a.item.title.localeCompare(b.item.title))
}

const withCode = <T extends { item: { totp: string } }>(logins: T[]) => logins.filter(({ item }) => parseTotp(item.totp))

/**
 * You had Even fill a password in, and that login has a two-factor code: the page
 * that asks for it next, in the same tab and on the same site, gets it without
 * another press. Once, and only for a few minutes. Holds no secret.
 */
type Expected = { itemId: string; until: number }
const EXPECT_MINUTES = 3

const readExpected = async () => (((await chrome.storage.session.get("expected")) as { expected?: Record<string, Expected> }).expected ?? {})

async function expectCode(tabId: number, itemId: string) {
  await chrome.storage.session.set({ expected: { ...(await readExpected()), [tabId]: { itemId, until: Date.now() + EXPECT_MINUTES * 60_000 } } })
}

/** The login whose code this page may have now, and then no longer. */
async function takeExpected(tabId: number, url: string | undefined) {
  const expected = await readExpected()
  const waiting = expected[tabId]
  if (!waiting) return null
  const old = waiting.until < Date.now()
  // Another site in between, such as a page that only passes you on: keep waiting.
  if (!old && !withCode(await loginsFor(url)).some(({ id }) => id === waiting.itemId)) return null
  delete expected[tabId]
  await chrome.storage.session.set({ expected })
  return old ? null : waiting.itemId
}

/** A fill somebody pressed a button for, waiting for the page's content script to come and get it. */
const pending = new Map<number, { itemId: string; submit: boolean; provider?: string; until: number }>()

async function fill(tabId: number, itemId: string, submit: boolean, provider?: string): Promise<FillAnswer> {
  const entries = await openEntries()
  if (!entries) return { ok: false, reason: "locked" }
  const item = entries.find((entry) => entry.id === itemId)?.item
  if (item?.type !== "login") return { ok: false, reason: "unreachable" }
  pending.set(tabId, { itemId, submit, provider, until: Date.now() + 5000 })
  const ask = () => chrome.tabs.sendMessage(tabId, { type: "even-fill" }, { frameId: 0 }) as Promise<FillResult | { failed: "locked" | "other-site" | "not-secure" } | undefined>
  try {
    let result = await ask().catch(() => undefined)
    if (!result) {
      // A page that was open before the extension was: bring the script in now. Only
      // works on the tab you opened the popup on; anywhere else it is refused.
      await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] })
      result = await ask()
    }
    if (!result) return { ok: false, reason: "unreachable" }
    if ("failed" in result) return { ok: false, reason: result.failed }
    let codeCopied = false
    const totp = "refused" in result || !result.password || result.code ? null : parseTotp(item.totp)
    if (totp) {
      await expectCode(tabId, itemId)
      // Also ready to paste, for a page whose field for it isn't recognised.
      await writeClipboard(totpCode(totp).code)
      void clearClipboardLater()
      codeCopied = true
    }
    void touch()
    return { ok: true, result, codeCopied }
  } catch {
    return { ok: false, reason: "unreachable" }
  } finally {
    pending.delete(tabId)
  }
}

/**
 * The content script comes for the login it was told to expect. `url` is what the
 * browser says the asking page is, not what the page says about itself.
 */
async function handOver(tabId: number, url: string, wants: { login: boolean; code: boolean }): Promise<FillRequestAnswer> {
  const waiting = pending.get(tabId)
  pending.delete(tabId)
  const entries = waiting && waiting.until > Date.now() ? await openEntries() : null
  const item = entries?.find((entry) => entry.id === waiting!.itemId)?.item
  const host = hostOf(url)
  if (!waiting || item?.type !== "login" || !host) return { failed: "locked" }
  if (!matchLogin(item.urls, url)) return { failed: "other-site" }
  if (!safeToFill(url)) return { failed: "not-secure" }
  // Through a provider: nothing of the login goes along, only which button to press.
  if (waiting.provider) {
    if (!item.signIns.some(({ provider }) => provider === waiting.provider)) return { failed: "locked" }
    return { host, username: "", password: "", code: "", submit: false, provider: waiting.provider }
  }
  const totp = wants.code ? parseTotp(item.totp) : null
  return {
    host,
    username: wants.login ? item.username : "",
    password: wants.login ? item.password : "",
    code: totp ? totpCode(totp).code : "",
    submit: waiting.submit,
  }
}

/**
 * A login you just signed in with that the vault doesn't have, waiting for your
 * yes. Per tab, because signing in usually moves on to another page. Kept where
 * the vault's items are (memory only), for five minutes at most, and gone when the
 * vault locks.
 */
type Offer = PillOffer & { itemId?: string; password: string; until: number }
const OFFER_MINUTES = 5

const readOffers = async () => (((await chrome.storage.session.get("offers")) as { offers?: Record<string, Offer> }).offers ?? {})

async function dropOffer(tabId: number) {
  const offers = await readOffers()
  if (!offers[tabId]) return
  delete offers[tabId]
  await chrome.storage.session.set({ offers })
}

async function offerFor(tabId: number) {
  const offer = (await readOffers())[tabId]
  if (!offer) return null
  if (offer.until > Date.now() && (await openEntries())) return offer
  await dropOffer(tabId)
  return null
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/**
 * A press on "Sign in with Google", until it shows whether that went anywhere: the
 * site is back, or still there, and asks for no sign-in any more. Then it becomes an
 * offer. Per tab, for ten minutes at most. Which provider and which site, no more.
 */
type Press = { provider: ProviderKey; url: string; until: number }
const PRESS_MINUTES = 10

const readPresses = async () => (((await chrome.storage.session.get("presses")) as { presses?: Record<string, Press> }).presses ?? {})

async function dropPress(tabId: number) {
  const presses = await readPresses()
  if (!presses[tabId]) return
  delete presses[tabId]
  await chrome.storage.session.set({ presses })
}

const signsInWith = (logins: Awaited<ReturnType<typeof loginsFor>>, providers: unknown[]) =>
  logins.some(({ item }) => item.signIns.some(({ provider }) => providers.includes(provider)))

async function notePress(tabId: number, url: string, provider: unknown) {
  const host = hostOf(url)
  if (!isProvider(provider) || !host || !safeToFill(url) || ownHost(provider, host)) return
  // Known already, or a locked vault that can't tell: nothing is kept.
  if (!(await openEntries()) || signsInWith(await loginsFor(url), [provider])) return dropPress(tabId)
  await dropOffer(tabId)
  await chrome.storage.session.set({ presses: { ...(await readPresses()), [tabId]: { provider, url, until: Date.now() + PRESS_MINUTES * 60_000 } } })
}

/** Signing in often starts on login.example.com and ends on app.example.com. Only for whether to offer; what is saved is where the press was. */
const family = (url: string) => hostOf(url)?.split(".").slice(-2).join(".")

/** The press of this tab whose sign-in seems done, as the page that is there now asks for none. */
async function donePress(tabId: number, url: string) {
  const press = (await readPresses())[tabId]
  if (!press) return null
  if (press.until < Date.now() || !(await openEntries())) {
    await dropPress(tabId)
    return null
  }
  return family(press.url) === family(url) ? press : null
}

/** Offers to keep the provider: with the site's only login, or else as a new one. */
async function offerPress(tabId: number, { provider, url }: Press) {
  const logins = await loginsFor(url)
  await dropPress(tabId)
  if (signsInWith(logins, [provider])) return null
  const existing = logins.length === 1 ? logins[0] : undefined
  const offer: Offer = {
    kind: existing ? "update" : "new",
    itemId: existing?.id,
    host: hostOf(url)!.replace(/^www\./, ""),
    username: existing?.item.username ?? "",
    provider,
    password: "",
    until: Date.now() + OFFER_MINUTES * 60_000,
  }
  await chrome.storage.session.set({ offers: { ...(await readOffers()), [tabId]: offer } })
  return offer
}

/** A page reports what was signed in with. Decides whether that is worth offering to save. */
async function noteSubmitted(tabId: number, url: string, username: string, password: string) {
  const host = hostOf(url)
  if (!host || !safeToFill(url) || !password || password.length > 10000 || username.length > 1000) return { offer: false }
  await dropPress(tabId)
  const logins = await loginsFor(url)
  // A locked vault can't tell what it has, nor save: nothing is kept.
  if (!(await openEntries())) return { offer: false }
  const known = username ? logins.filter(({ item }) => sameName(item.username, username)) : logins
  if (known.some(({ item }) => item.password === password)) {
    await dropOffer(tabId)
    return { offer: false }
  }
  // The same name with another password, or the site's only login and no name seen: a changed password.
  const existing = username ? known[0] : logins.length === 1 ? logins[0] : undefined
  const offer: Offer = {
    kind: existing ? "update" : "new",
    itemId: existing?.id,
    host: host.replace(/^www\./, ""),
    username: existing ? existing.item.username : username,
    password,
    until: Date.now() + OFFER_MINUTES * 60_000,
  }
  await chrome.storage.session.set({ offers: { ...(await readOffers()), [tabId]: offer } })
  return { offer: true }
}

async function saveOffer(tabId: number) {
  const offer = await offerFor(tabId)
  if (!offer) return { ok: false }
  if (offer.kind === "update" && offer.itemId) {
    // On top of the newest version, so a change made elsewhere isn't lost.
    const item = (await refresh())?.find((entry) => entry.id === offer.itemId)?.item
    if (item?.type !== "login") return { ok: false }
    if (offer.provider) {
      if (!item.signIns.some(({ provider }) => provider === offer.provider)) await change(offer.itemId, { ...item, signIns: [...item.signIns, { provider: offer.provider, account: "" }] })
    } else await change(offer.itemId, {
      ...item,
      password: offer.password,
      history: [{ password: item.password, until: new Date().toISOString() }, ...item.history].slice(0, 20),
    })
  } else {
    await add({ type: "login", title: offer.host, username: offer.username, password: offer.password, urls: [offer.host], totp: "", passkeys: [], signIns: offer.provider ? [{ provider: offer.provider, account: "" }] : [], notes: "", fields: [], favorite: false, group: "", history: [] })
  }
  await dropOffer(tabId)
  return { ok: true }
}

/**
 * A passkey a page asks for, waiting for your press in the bar. Per tab; the newest
 * question counts. What a page says is only taken in a shape that makes sense, and
 * its origin is the browser's word, not the page's. Holds no secret.
 */
const bytes = (max: number) => z.string().max(max).regex(/^[A-Za-z0-9_-]+$/)
const questionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("create"),
    id: z.string().min(1).max(100),
    rpId: z.string().min(1).max(253),
    rpName: z.string().transform((name) => name.slice(0, 200)),
    userId: bytes(90),
    userName: z.string().transform((name) => name.slice(0, 200)),
    userDisplayName: z.string().transform((name) => name.slice(0, 200)),
    challenge: bytes(5000),
    exclude: z.array(z.string().max(1400)).max(200),
  }),
  z.object({
    kind: z.literal("get"),
    id: z.string().min(1).max(100),
    rpId: z.string().min(1).max(253),
    challenge: bytes(5000),
    allow: z.array(z.string().max(1400)).max(200),
    conditional: z.boolean(),
  }),
])
type Question = z.infer<typeof questionSchema> & { origin: string; until: number }
/** As long as a page may wait at most (passkeys.ts), and a little. */
const QUESTION_MINUTES = 11
/** One that stands by on a sign-in page waits as long as the page does. */
const STANDING_MINUTES = 12 * 60

const readQuestions = async () => (((await chrome.storage.session.get("passkeys")) as { passkeys?: Record<string, Question> }).passkeys ?? {})

async function dropQuestion(tabId: number, id?: string) {
  const passkeys = await readQuestions()
  if (!passkeys[tabId] || (id !== undefined && passkeys[tabId].id !== id)) return
  delete passkeys[tabId]
  await chrome.storage.session.set({ passkeys })
}

/** The question of the page that is in this tab now. */
async function questionFor(tabId: number, url: string | undefined) {
  const question = (await readQuestions())[tabId]
  if (!question || !url || question.until < Date.now() || new URL(url).origin !== question.origin) return null
  return question
}

/** The logins that have a passkey this question accepts, one line for each passkey. */
const passkeysFor = (entries: Entry[], question: Question): PillItem[] => {
  const accepts = question.kind === "get" ? question.allow : question.exclude
  return entries
    .flatMap(({ id, item }) =>
      item?.type !== "login"
        ? []
        : item.passkeys
            .filter((passkey) => passkey.rpId === question.rpId && (accepts.includes(passkey.credentialId) || (question.kind === "get" && accepts.length === 0)))
            .map((passkey) => ({ id, title: item.title, username: passkey.userName || passkey.userDisplayName || item.username, credentialId: passkey.credentialId }))
    )
    .sort((a, b) => a.title.localeCompare(b.title))
}

/** A page asks for a passkey: whether Even takes the question, or the browser should. */
async function takeQuestion(tabId: number, url: string, asked: unknown): Promise<{ take: boolean }> {
  const question = questionSchema.safeParse(asked).data
  const host = hostOf(url)
  // A name that isn't the page's own site: the browser knows what to say. The app checks it again, more precisely.
  if (!question || !host || !safeToFill(url) || (host !== question.rpId && !host.endsWith(`.${question.rpId}`))) return { take: false }
  const standing = question.kind === "get" && question.conditional
  const waiting: Question = { ...question, origin: new URL(url).origin, until: Date.now() + (standing ? STANDING_MINUTES : QUESTION_MINUTES) * 60_000 }
  const entries = await openEntries()
  if (!standing && !(entries ? question.kind === "create" || passkeysFor(entries, waiting).length > 0 : await lockedVault())) return { take: false }
  await chrome.storage.session.set({ passkeys: { ...(await readQuestions()), [tabId]: waiting } })
  return { take: true }
}

/** The page gets its answer, once. */
async function answerQuestion(tabId: number, answer: PasskeyAnswer) {
  await dropQuestion(tabId, answer.id)
  await chrome.tabs.sendMessage(tabId, { type: "even-passkey-done", answer }, { frameId: 0 }).catch(() => {})
}

/** What the bar shows for the question of this tab; null when there is nothing for Even to do after all. */
async function showQuestion(tabId: number, url: string | undefined, again: boolean): Promise<PillPasskey | null> {
  const question = await questionFor(tabId, url)
  if (!question || !url) return null
  if (again) await status()
  const entries = await openEntries()
  if (!entries) {
    if (await lockedVault()) return { kind: "locked" }
  } else if (question.kind === "create") {
    const host = hostOf(url)!.replace(/^www\./, "")
    const account = question.userName || question.userDisplayName
    if (passkeysFor(entries, question).length > 0) return { kind: "known", host, account }
    const places = (await loginsFor(url)).map(({ id, item }): PillItem => ({ id, title: item.title, username: item.username }))
    // The login with the same name, or else the only one there is.
    const place = places.find(({ username }) => account && sameName(username, account)) ?? (places.length === 1 ? places[0] : undefined)
    return { kind: "create", host, account, places, place: place?.id ?? null }
  } else {
    const items = passkeysFor(entries, question)
    // No one asked for a passkey yet: the site's other logins can be chosen here too.
    if (question.conditional && items.length > 0)
      for (const { id, item } of await loginsFor(url))
        if ((item.password || item.signIns.length) && !items.some((known) => known.id === id)) items.push(...waysOf(id, item))
    if (items.length > 0) return { kind: "get", items }
  }
  // Unlocked, and there is none for this site: the browser may have one.
  if (question.kind === "get" && question.conditional) return null
  await answerQuestion(tabId, { id: question.id, native: true })
  return null
}

/** You pressed the button: the app makes the passkey, or signs in with one. */
async function useQuestion(tabId: number, url: string | undefined, itemId: string | null, credentialId: string | undefined): Promise<PasskeyUse> {
  const question = await questionFor(tabId, url)
  if (!question) return { ok: false, reason: "gone" }
  const { id, origin, rpId, challenge } = question
  try {
    if (question.kind === "create") {
      const { rpName, userId, userName, userDisplayName } = question
      await answerQuestion(tabId, { id, created: await createPasskey(itemId, { origin, rpId, challenge, rpName, userId, userName, userDisplayName }) })
    } else {
      if (!itemId || !credentialId || (question.allow.length > 0 && !question.allow.includes(credentialId))) return { ok: false, reason: "failed" }
      await answerQuestion(tabId, { id, signed: await usePasskey(itemId, credentialId, { origin, rpId, challenge }) })
    }
    return { ok: true }
  } catch (error) {
    if (error instanceof SaveError && error.reason === "locked") return { ok: false, reason: "locked" }
    // Not this site's to ask: the browser tells the page so.
    if (!(error instanceof OtherSiteError)) return { ok: false, reason: "failed" }
    await answerQuestion(tabId, { id, native: true })
    return { ok: false, reason: "gone" }
  }
}

/** What the page-check says of a waiting question: whether its bar should be up. */
async function questionShows(tabId: number, url: string, id: string | null) {
  const question = await questionFor(tabId, url)
  // Another one is of the page that was here before this one.
  if (!question || question.id !== id) return false
  if (question.kind === "create" || !question.conditional) return true
  const entries = await openEntries()
  return entries !== null && passkeysFor(entries, question).length > 0
}

async function dropExpected(tabId: number) {
  const expected = await readExpected()
  if (!expected[tabId]) return
  delete expected[tabId]
  await chrome.storage.session.set({ expected })
}

chrome.tabs.onRemoved.addListener((tabId) => {
  void dropOffer(tabId)
  void dropExpected(tabId)
  void dropPress(tabId)
  void dropQuestion(tabId)
})

// The vault opened or locked: pages that are open look again at which bar they show.
chrome.storage.session.onChanged.addListener((changes) => {
  if (!("owner" in changes)) return
  void chrome.tabs.query({ active: true }).then((tabs) => {
    for (const tab of tabs) if (tab.id !== undefined) void chrome.tabs.sendMessage(tab.id, { type: "even-recheck" }, { frameId: 0 }).catch(() => {})
  })
})

const OWN = chrome.runtime.getURL("")
const toPage = (tabId: number, message: unknown) => chrome.tabs.sendMessage(tabId, message, { frameId: 0 }).catch(() => {})

chrome.runtime.onMessage.addListener((message: Message | PageMessage, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return
  const answer = (work: Promise<unknown>) => {
    work.then(respond, () => respond(undefined))
    return true
  }
  const tabId = sender.tab?.id

  // A web page's content script: the few questions it may ask, and nothing else.
  if (!sender.url?.startsWith(OWN)) {
    if (tabId === undefined || sender.frameId !== 0 || !sender.url) return
    const url = sender.url
    if (message.type === "page-check") {
      const fields = message.fields === true
      const code = message.code === true && !fields
      const providers = Array.isArray(message.providers) ? message.providers : []
      return answer(
        offerFor(tabId).then(async (offer) => {
          if (await questionShows(tabId, url, typeof message.passkey === "string" ? message.passkey : null)) return { show: "passkey" }
          const next = code && safeToFill(url) ? await takeExpected(tabId, url) : null
          if (next) void fill(tabId, next, true)
          if (offer) return { show: "offer" }
          const press = fields || code || providers.length ? null : await donePress(tabId, url)
          if (press) {
            // A page that only passes you on is gone in a moment.
            if (message.settled !== true) return { show: null, later: true }
            if (await offerPress(tabId, press)) return { show: "offer" }
          }
          if (next || !(fields || code || providers.length) || !safeToFill(url)) return { show: null }
          const logins = await loginsFor(url)
          if (code && withCode(logins).length > 0) return { show: "code" }
          if (fields && logins.length > 0) return { show: "logins" }
          if (!fields && signsInWith(logins, providers)) return { show: "through" }
          if (!fields && !code) return { show: null }
          // A locked vault can't tell whether it has a login for this site: it offers to be opened.
          return { show: (await lockedVault()) ? "locked" : null }
        })
      )
    }
    if (message.type === "passkey-ask") return answer(takeQuestion(tabId, url, message.question))
    if (message.type === "passkey-cancel") return answer(dropQuestion(tabId, String(message.id)))
    if (message.type === "page-submitted") return answer(noteSubmitted(tabId, url, String(message.username ?? ""), String(message.password ?? "")))
    if (message.type === "page-provider") return answer(notePress(tabId, url, message.provider))
    if (message.type === "fill-request") return answer(handOver(tabId, url, { login: message.login === true, code: message.code === true }))
    return
  }

  // The extension's own pages.
  if (message.type === "clipboard-copied") return void clearClipboardLater()
  if (message.type === "fill") {
    const target = message.tabId ?? tabId
    if (target === undefined) return
    return answer(fill(target, message.itemId, message.submit, message.provider))
  }
  if (tabId === undefined) return
  if (message.type === "pill-items")
    return answer(
      Promise.all([offerFor(tabId), loginsFor(sender.tab?.url)]).then(async ([offer, logins]) => ({
        locked: !offer && !logins.length && (await lockedVault()),
        offer: offer ? ({ kind: offer.kind, host: offer.host, username: offer.username, provider: offer.provider } satisfies PillOffer) : null,
        items: message.code
          ? withCode(logins).map(({ id, item }): PillItem => ({ id, title: item.title, username: item.username }))
          : logins.flatMap(({ id, item }) => waysOf(id, item)).filter(({ provider }) => provider || !message.through),
      }))
    )
  if (message.type === "pill-passkey") return answer(showQuestion(tabId, sender.tab?.url, message.again === true))
  if (message.type === "passkey-use") return answer(useQuestion(tabId, sender.tab?.url, message.itemId, message.credentialId))
  if (message.type === "passkey-leave")
    return answer(questionFor(tabId, sender.tab?.url).then((question) => question && answerQuestion(tabId, message.known ? { id: question.id, error: "InvalidStateError" } : { id: question.id, native: true })))
  if (message.type === "show-app") return void showApp()
  if (message.type === "offer-save") return answer(saveOffer(tabId).catch(() => ({ ok: false })))
  if (message.type === "offer-dismiss") return void dropOffer(tabId)
  if (message.type === "pill-resize") return void toPage(tabId, { type: "even-pill-size", height: Math.min(Math.max(Number(message.height) || 0, 0), 420) })
  if (message.type === "pill-close") return void toPage(tabId, { type: "even-pill-close", dismiss: message.dismiss === true })
})

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "auto-lock") void lockIfClosed()
  if (alarm.name === "clear-clipboard") void writeClipboard()
})

const watchIdle = () => chrome.alarms.create("auto-lock", { periodInMinutes: 1 })
chrome.runtime.onInstalled.addListener(() => {
  watchIdle()
  // An earlier version signed in to Even itself: what it kept of that goes.
  void chrome.storage.local.remove(["token", "account", "hasVault"])
})
chrome.runtime.onStartup.addListener(watchIdle)
