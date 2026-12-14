import "./zod"
import { fromBase64, toBase64, wipe } from "@even/vault-core/bytes"
import { openItem, sealItem, type VaultItem } from "@even/vault-core/items"
import * as keys from "@even/vault-core/keys"
import { SealError } from "@even/vault-core/seal"
import type { AccountState, SealedItem, Unlocked } from "@even/vault-core/wire"
import { AUTO_LOCK_MINUTES } from "./config"
import { api, ApiError, readSession } from "./session"

/**
 * The open vault in the extension. A popup lives only while it is on screen, so the
 * keys of an unlocked vault wait in chrome.storage.session: memory only, never on
 * disk, gone when the browser closes, and out of reach of web pages and content
 * scripts. Locking (by hand, or after AUTO_LOCK_MINUTES unused) clears it.
 */

type Keys = {
  userId: string
  /** Base64, per vault id. */
  vaultKeys: Record<string, string>
}
type Open = Keys & {
  lastUse: number
  /** The sealed items as last read, so the popup shows at once; still sealed. */
  sealed: SealedItem[]
}

export type Entry = Omit<SealedItem, "data"> & { item: VaultItem | null }

export class WrongPasswordError extends Error {}

/**
 * Three values, each written on its own. Only unlocking writes the keys, so nothing
 * that was still busy when the vault locked (a click, a list being read again) can
 * put them back.
 */
const STORED = ["keys", "sealed", "lastUse"] as const

async function read(): Promise<Open | null> {
  const { keys, sealed, lastUse } = (await chrome.storage.session.get([...STORED])) as { keys?: Keys; sealed?: SealedItem[]; lastUse?: number }
  return keys ? { ...keys, sealed: sealed ?? [], lastUse: lastUse ?? 0 } : null
}

/** Keeps the list as last read, unless the vault locked in the meantime. */
async function writeSealed(sealed: SealedItem[]) {
  await chrome.storage.session.set({ sealed, lastUse: Date.now() })
  if (!(await read())) await chrome.storage.session.remove([...STORED])
}

export async function lock() {
  // With the keys goes a login that was waiting to be saved (background.ts).
  await chrome.storage.session.remove([...STORED, "offers"])
  await api("/api/vault/lock", { method: "POST" }).catch(() => {})
}

/** The open vault, or null when it is locked, was left too long, or belongs to someone else. */
async function current() {
  const [open, session] = await Promise.all([read(), readSession()])
  if (!open) return null
  if (!session || session.account.id !== open.userId || Date.now() - open.lastUse > AUTO_LOCK_MINUTES * 60_000) {
    await lock()
    return null
  }
  return open
}

/** Locks a vault nobody used for too long; the background asks this every minute. */
export const lockIfIdle = () => current().then(() => undefined)

function openAll(open: Open): Entry[] {
  const vaultKeys = new Map(Object.entries(open.vaultKeys).map(([id, key]) => [id, fromBase64(key)]))
  const entries = open.sealed.map(({ data, ...rest }) => {
    const key = vaultKeys.get(rest.vaultId)
    let item: VaultItem | null = null
    try {
      if (key) item = openItem(key, rest.vaultId, rest.id, rest.revision, data)
    } catch {
      // Listed as an item that can't be opened.
    }
    return { ...rest, item }
  })
  wipe(...vaultKeys.values())
  return entries.filter((entry) => entry.deletedAt === null)
}

/** The items of an open vault straight from memory; null when it is locked. */
export const openEntries = () => current().then((open) => (open ? openAll(open) : null))

export type VaultStatus = { status: "none" } | { status: "locked" } | { status: "open"; entries: Entry[] }

/** What the popup shows first: straight from memory when the vault is open. */
export async function status(): Promise<VaultStatus> {
  const open = await current()
  if (open) return { status: "open", entries: openAll(open) }
  const account = await api<AccountState>("/api/vault/account")
  return { status: account.exists ? "locked" : "none" }
}

/** Reads the items again from the API; answers null when the vault locked meanwhile. */
export async function refresh(): Promise<Entry[] | null> {
  const open = await current()
  if (!open) return null
  try {
    const { items } = await api<{ items: SealedItem[] }>("/api/vault/items")
    await writeSealed(items)
    return (await read()) ? openAll({ ...open, sealed: items }) : null
  } catch (error) {
    if (error instanceof ApiError && error.status === 423) {
      await lock()
      return null
    }
    throw error
  }
}

export async function unlock(password: string) {
  const session = await readSession()
  if (!session) throw new Error("Not signed in")
  const userId = session.account.id
  const account = await api<AccountState>("/api/vault/account")
  if (!account.exists) throw new Error("No vault")
  const derived = await keys.deriveFromPassword(password, account.kdf)
  try {
    const unlocked = await api<Unlocked>("/api/vault/unlock", { method: "POST", body: { authKey: toBase64(derived.authKey) } })
    const accountKey = keys.openAccountKey(userId, derived.wrapKey, unlocked.wrappedAccountKey)
    const vaultKeys: Record<string, string> = {}
    for (const vault of unlocked.vaults) {
      if (vault.keyKind !== "account") continue
      const key = keys.openVaultKey(userId, vault.id, accountKey, vault.wrappedKey)
      vaultKeys[vault.id] = toBase64(key)
      wipe(key)
    }
    // The account key itself is not kept: the vault keys are all the extension needs.
    wipe(accountKey)
    const { items } = await api<{ items: SealedItem[] }>("/api/vault/items")
    const open = { userId, vaultKeys, lastUse: Date.now(), sealed: items }
    await chrome.storage.session.set({ keys: { userId, vaultKeys }, sealed: items, lastUse: open.lastUse })
    return openAll(open)
  } catch (error) {
    if (error instanceof SealError || (error instanceof ApiError && error.status === 403)) throw new WrongPasswordError()
    throw error
  } finally {
    wipe(derived.wrapKey, derived.authKey)
  }
}

/** The vault was used: its time until locking starts again. */
export const touch = () => chrome.storage.session.set({ lastUse: Date.now() })

/** Saves a change to an item, on top of the version last read. */
export async function change(id: string, item: VaultItem) {
  const open = await current()
  const old = open?.sealed.find((sealed) => sealed.id === id)
  const keyText = old && open?.vaultKeys[old.vaultId]
  if (!open || !old || !keyText) throw new Error("Locked")
  const revision = old.revision + 1
  const key = fromBase64(keyText)
  const data = sealItem(key, old.vaultId, id, revision, item)
  wipe(key)
  const saved = await api<{ item: SealedItem }>(`/api/vault/items/${id}`, { method: "PUT", body: { vaultId: old.vaultId, revision, data } })
  await writeSealed(open.sealed.map((sealed) => (sealed.id === id ? saved.item : sealed)))
}

/** Saves a new item in the person's first vault. */
export async function add(item: VaultItem) {
  const open = await current()
  const vaultId = open && Object.keys(open.vaultKeys)[0]
  if (!open || !vaultId) throw new Error("Locked")
  const id = crypto.randomUUID()
  const key = fromBase64(open.vaultKeys[vaultId]!)
  const data = sealItem(key, vaultId, id, 1, item)
  wipe(key)
  const saved = await api<{ item: SealedItem }>(`/api/vault/items/${id}`, { method: "PUT", body: { vaultId, revision: 1, data } })
  const sealed = [...open.sealed, saved.item]
  await writeSealed(sealed)
  return openAll({ ...open, sealed })
}
