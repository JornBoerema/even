import {
  itemsAnswerSchema,
  passkeyCreateAnswerSchema,
  passkeyGetAnswerSchema,
  saveAnswerSchema,
  type LinkEntry,
  type LinkState,
  type PasskeyCreate,
  type PasskeyGet,
} from "@even/vault-core/browser"
import type { VaultItem } from "@even/vault-core/items"
import * as app from "./app"

/**
 * The vault as the extension has it: what the Even inloggen app's open vault holds,
 * handed over by the app (lib/app.ts). The extension has no keys, no sign-in and
 * no lock of its own: it is open while the app's vault is, and locked when that
 * is. Saving goes through the app too, which seals and sends.
 *
 * A popup lives only while it is on screen, so the items wait in
 * chrome.storage.session: memory only, never on disk, gone when the browser
 * closes, and out of reach of web pages and content scripts.
 */

export type Entry = LinkEntry
export type Owner = { id: string; email: string }

type Open = {
  owner: Owner
  /** The app's mark of its items: another one means they changed there. */
  stamp: string
  entries: Entry[]
  /** When the app last said its vault is open. */
  seen: number
}

/** Why the vault is not open here, as the app last said. */
export type Closed = Exclude<LinkState, "open">

export class SaveError extends Error {
  reason: "conflict" | "too-long" | "failed" | "locked"
  constructor(reason: SaveError["reason"]) {
    super(reason)
    this.reason = reason
  }
}

/** The page may not use passkeys of the site it named. */
export class OtherSiteError extends Error {}

/** How often an open vault checks that the app's is still open, and a closed one asks whether it is. */
const CHECK_EVERY = 5_000
/** Using the vault here keeps the app's from locking by itself; told no more often than this. */
const USED_EVERY = 30_000

const STORED = ["owner", "stamp", "entries", "seen"] as const

async function read(): Promise<Open | null> {
  const { owner, stamp, entries, seen } = (await chrome.storage.session.get([...STORED])) as Partial<Open>
  return owner && entries ? { owner, stamp: stamp ?? "", entries, seen: seen ?? 0 } : null
}

/** Forgets the items, and what was waiting for a page: a login to save, a code to fill in (background.ts). `why`: what the app said. */
async function forget(why: Closed) {
  await chrome.storage.session.remove([...STORED, "offers", "presses", "expected"])
  await chrome.storage.session.set({ closed: why, asked: Date.now() })
}

/** Reads the items from the app, a page at a time. `fresh`: the app reads them from the API again first. */
async function load(fresh: boolean): Promise<Open | Closed> {
  const entries: Entry[] = []
  let after = 0
  for (;;) {
    const { told, body } = await app.ask({ type: "items", after, fresh: fresh && after === 0 }, itemsAnswerSchema)
    if (told.state !== "open") return told.state
    if (!body || !told.user) return "unreachable"
    entries.push(...body.entries)
    if (body.next === null) {
      const open: Open = { owner: told.user, stamp: told.stamp ?? "", entries, seen: Date.now() }
      await chrome.storage.session.set(open)
      await chrome.storage.session.remove("closed")
      return open
    }
    // The app moves on with every page; one that doesn't would never end.
    if (body.next <= after) return "unreachable"
    after = body.next
  }
}

async function loadOrForget(fresh: boolean) {
  const open = await load(fresh)
  if (typeof open !== "string") return open
  await forget(open)
  return null
}

/**
 * The open vault, or null. What is held is checked with the app now and then: it
 * goes when the app's vault locked, the app quit, or someone else's vault is open
 * there, and is read again when the items changed there. `force`: ask the app now.
 */
async function current(force = false): Promise<Open | null> {
  const open = await read()
  if (open) {
    if (!force && Date.now() - open.seen < CHECK_EVERY) return open
    const told = await app.status()
    if (told.state !== "open" || told.user?.id !== open.owner.id) {
      await forget(told.state === "open" ? "unreachable" : told.state)
      return told.state === "open" ? loadOrForget(false) : null
    }
    if (told.stamp !== open.stamp) return loadOrForget(false)
    await chrome.storage.session.set({ seen: Date.now() })
    return open
  }
  // Nothing held: the app is asked, but not on every page that loads.
  const { asked } = (await chrome.storage.session.get("asked")) as { asked?: number }
  if (!force && asked && Date.now() - asked < CHECK_EVERY) return null
  return loadOrForget(false)
}

const shown = (open: Open) => open.entries

/** The items of an open vault; null when it is not open. */
export const openEntries = () => current().then((open) => (open ? shown(open) : null))

export type VaultStatus = { status: "open"; entries: Entry[]; owner: Owner } | { status: Closed }

/** What the popup shows first: asks the app now. */
export async function status(): Promise<VaultStatus> {
  const open = await current(true)
  if (open) return { status: "open", entries: shown(open), owner: open.owner }
  const { closed } = (await chrome.storage.session.get("closed")) as { closed?: Closed }
  return { status: closed ?? "unreachable" }
}

/** Whether the app has a vault that is locked now: then there may be a login for this site in it. */
export async function lockedVault() {
  if (await current()) return false
  return ((await chrome.storage.session.get("closed")) as { closed?: Closed }).closed === "locked"
}

/** Has the app read the items again from the API; answers null when the vault closed meanwhile. */
export async function refresh(): Promise<Entry[] | null> {
  if (!(await read())) return null
  const open = await loadOrForget(true)
  return open ? shown(open) : null
}

/** Checks with the app that its vault is still open; the background asks this every minute. */
export const lockIfClosed = async () => {
  if (await read()) await current(true)
}

/** Locks the app's vault, and with it this. */
export async function lock() {
  await app.lock()
  await forget("locked")
}

/** Brings the app to the front, to unlock it there; starts it when it isn't running. */
export const showApp = () => app.show()

/** The vault was used here: the app's time until locking by itself starts again. */
export async function touch() {
  const { used } = (await chrome.storage.session.get("used")) as { used?: number }
  if (used && Date.now() - used < USED_EVERY) return
  await chrome.storage.session.set({ used: Date.now() })
  await app.status(true)
}

/** Has the app save an item, and keeps what it saved. `id` null: a new item. */
async function save(id: string | null, item: VaultItem) {
  const open = await current()
  if (!open) throw new SaveError("locked")
  const { told, body } = await app.ask({ type: "save", id, item }, saveAnswerSchema)
  if (!body) throw new SaveError(told.state === "open" ? "failed" : "locked")
  if ("error" in body) throw new SaveError(body.error)
  return keep(open, body.entry, told.stamp)
}

/** Keeps an item the app just saved among the others. */
async function keep(open: Open, saved: Entry, stamp: string | undefined) {
  const entries = [...open.entries.filter((entry) => entry.id !== saved.id), saved]
  // Unless the vault closed in the meantime.
  if (await read()) await chrome.storage.session.set({ entries, stamp: stamp ?? open.stamp, seen: Date.now() })
  return entries
}

/** Has the app make a passkey and save it in a login (`item` null: a new one). Answers what the site gets. */
export async function createPasskey(item: string | null, request: PasskeyCreate) {
  const open = await current()
  if (!open) throw new SaveError("locked")
  const { told, body } = await app.ask({ type: "passkey-create", item, ...request }, passkeyCreateAnswerSchema)
  if (!body) throw new SaveError(told.state === "open" ? "failed" : "locked")
  if ("error" in body) throw body.error === "other-site" ? new OtherSiteError() : new SaveError(body.error)
  await keep(open, body.entry, told.stamp)
  return body.passkey
}

/** Has the app sign in with a passkey: its key never comes here. */
export async function usePasskey(item: string, credentialId: string, request: PasskeyGet) {
  const { told, body } = await app.ask({ type: "passkey-get", item, credentialId, ...request }, passkeyGetAnswerSchema)
  if (!body) throw new SaveError(told.state === "open" ? "failed" : "locked")
  if ("error" in body) throw body.error === "other-site" ? new OtherSiteError() : new SaveError(body.error)
  return body.passkey
}

/** Saves a change to an item. */
export const change = (id: string, item: VaultItem) => save(id, item)

/** Saves a new item. */
export const add = (item: VaultItem) => save(null, item)
