import { useSyncExternalStore } from "react"
import { bridgeRequestSchema, sealForBridge, type BridgeAnswer } from "@even/vault-core/bridge"
import { toBase64, wipe } from "@even/vault-core/bytes"
import { openItem, sealItem, type VaultItem } from "@even/vault-core/items"
import * as keys from "@even/vault-core/keys"
import { parseRecoveryKey } from "@even/vault-core/recovery"
import { SealError } from "@even/vault-core/seal"
import type { AccountState, SealedItem, Setup, Unlocked } from "@even/vault-core/wire"
import { api, ApiError } from "./api"

/**
 * The open vault. Keys and opened items live here, in memory, and nowhere else:
 * not in localStorage, not in the query cache, not in the address. Locking wipes
 * them; so does closing the window.
 */

export type Entry = {
  id: string
  vaultId: string
  revision: number
  /** Null when it could not be opened: a damaged item, or one sealed some other way. */
  item: VaultItem | null
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}

export type VaultState =
  | { status: "loading" }
  | { status: "failed"; message: string }
  /** No vault yet: the person sets one up. */
  | { status: "none" }
  | { status: "locked" }
  | { status: "open"; entries: Entry[] }

/** The master password or recovery key was not right. */
export class WrongKeyError extends Error {}
/** Another device changed this item first; the newer one is shown now. */
export class ConflictError extends Error {}

let state: VaultState = { status: "loading" }
let userId: string | null = null
let kdf: keys.KdfParams | null = null
let accountKey: Uint8Array | null = null
let wrappedRecoveryKey: string | null = null
const vaultKeys = new Map<string, Uint8Array>()

const listeners = new Set<() => void>()
function set(next: VaultState) {
  state = next
  for (const listener of listeners) listener()
}

export function useVault() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => state
  )
}

function forget() {
  wipe(accountKey, ...vaultKeys.values())
  accountKey = null
  wrappedRecoveryKey = null
  vaultKeys.clear()
}

const failure = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Asks whether this person has a vault. Run when the app opens, and for another person after signing in again. */
export async function load(user: string) {
  if (userId !== user) forget()
  userId = user
  if (accountKey) return
  set({ status: "loading" })
  try {
    const account = await api<AccountState>("/account")
    kdf = account.exists ? account.kdf : null
    set({ status: account.exists ? "locked" : "none" })
  } catch (error) {
    set({ status: "failed", message: failure(error) })
  }
}

function open(sealed: SealedItem): Entry {
  const key = vaultKeys.get(sealed.vaultId)
  let item: VaultItem | null = null
  try {
    if (key) item = openItem(key, sealed.vaultId, sealed.id, sealed.revision, sealed.data)
  } catch {
    // Shown as an item that can't be opened, never dropped silently.
  }
  const { data: _data, ...rest } = sealed
  return { ...rest, item }
}

/** Takes what the API hands over once a lock is proven, and opens it with the account key. */
async function enter(user: string, key: Uint8Array, unlocked: Unlocked) {
  forget()
  accountKey = key
  wrappedRecoveryKey = unlocked.wrappedRecoveryKey
  for (const vault of unlocked.vaults)
    if (vault.keyKind === "account") vaultKeys.set(vault.id, keys.openVaultKey(user, vault.id, key, vault.wrappedKey))
  await refresh()
  touch()
}

/** Reads the items again: when the window comes back, and after another device's change. */
export async function refresh() {
  if (!accountKey) return
  try {
    const { items } = await api<{ items: SealedItem[] }>("/items")
    if (accountKey) set({ status: "open", entries: items.map(open) })
  } catch (error) {
    if (error instanceof ApiError && error.status === 423) return lock()
    if (state.status !== "open") throw error
  }
}

/** Sets a vault up. Answers the recovery key, to show once. */
export async function setup(password: string) {
  if (!userId) throw new Error("Not signed in")
  const account = await keys.createAccount(userId, password)
  const vaultId = crypto.randomUUID()
  const vault = keys.createVaultKey(userId, vaultId, account.accountKey)
  wipe(vault.vaultKey)
  const body: Setup = {
    password: account.password,
    recovery: account.recovery,
    publicKey: account.publicKey,
    wrappedPrivateKey: account.wrappedPrivateKey,
    vault: { id: vaultId, wrappedKey: vault.wrappedKey },
  }
  const unlocked = await api<Unlocked>("/account", { method: "POST", body })
  kdf = account.password.kdf
  await enter(userId, account.accountKey, unlocked)
  return account.recoveryKey
}

export async function unlock(password: string) {
  if (!userId || !kdf) throw new Error("No vault")
  const derived = await keys.deriveFromPassword(password, kdf)
  try {
    const unlocked = await api<Unlocked>("/unlock", { method: "POST", body: { authKey: toBase64(derived.authKey) } })
    await enter(userId, keys.openAccountKey(userId, derived.wrapKey, unlocked.wrappedAccountKey), unlocked)
  } catch (error) {
    if (error instanceof SealError || (error instanceof ApiError && error.status === 403))
      throw new WrongKeyError(failure(error))
    throw error
  } finally {
    wipe(derived.wrapKey, derived.authKey)
  }
}

/**
 * Forgot the master password: the recovery key opens the vault, a new master
 * password goes on it, and the recovery key is replaced. Answers the new one.
 */
export async function recover(recoveryKey: string, newPassword: string) {
  if (!userId) throw new Error("No vault")
  const secret = parseRecoveryKey(recoveryKey)
  if (!secret) throw new WrongKeyError()
  const derived = keys.deriveFromRecovery(secret)
  const proof = { by: "recovery" as const, authKey: toBase64(derived.authKey) }
  try {
    const unlocked = await api<Unlocked>("/recover", { method: "POST", body: { authKey: proof.authKey } })
    const key = keys.openAccountKeyByRecovery(userId, derived.wrapKey, unlocked.wrappedAccountKey)
    const password = await keys.changePassword(userId, newPassword, key)
    await api("/password", { method: "PUT", body: { proof, password } })
    kdf = password.kdf
    const renewed = keys.renewRecoveryKey(userId, key)
    await api("/recovery", { method: "PUT", body: { proof, recovery: renewed.lock } })
    await enter(userId, key, { ...unlocked, wrappedRecoveryKey: renewed.lock.wrappedRecoveryKey })
    return renewed.recoveryKey
  } catch (error) {
    if (error instanceof SealError || (error instanceof ApiError && error.status === 403))
      throw new WrongKeyError(failure(error))
    throw error
  } finally {
    wipe(derived.wrapKey, derived.authKey, secret)
  }
}

export function lock() {
  if (!accountKey && state.status !== "open") return
  forget()
  set({ status: "locked" })
  // The API forgets too; if this doesn't arrive its own time limit does it.
  void api("/lock", { method: "POST" }).catch(() => {})
}

async function proofByPassword(password: string) {
  if (!kdf) throw new Error("No vault")
  const derived = await keys.deriveFromPassword(password, kdf)
  const proof = { by: "password" as const, authKey: toBase64(derived.authKey) }
  wipe(derived.wrapKey, derived.authKey)
  return proof
}

const wrongAs = (error: unknown) =>
  error instanceof ApiError && error.status === 403 ? new WrongKeyError(failure(error)) : error

export async function changePassword(current: string, next: string) {
  if (!userId || !accountKey) throw new Error("Locked")
  const proof = await proofByPassword(current)
  const password = await keys.changePassword(userId, next, accountKey)
  try {
    await api("/password", { method: "PUT", body: { proof, password } })
  } catch (error) {
    throw wrongAs(error)
  }
  kdf = password.kdf
}

/** The recovery key of the open vault, to show again. */
export function recoveryKey() {
  if (!userId || !accountKey || !wrappedRecoveryKey) throw new Error("Locked")
  return keys.readRecoveryKey(userId, accountKey, wrappedRecoveryKey)
}

/** A new recovery key; the old one stops working. */
export async function renewRecoveryKey(password: string) {
  if (!userId || !accountKey) throw new Error("Locked")
  const proof = await proofByPassword(password)
  const renewed = keys.renewRecoveryKey(userId, accountKey)
  try {
    await api("/recovery", { method: "PUT", body: { proof, recovery: renewed.lock } })
  } catch (error) {
    throw wrongAs(error)
  }
  wrappedRecoveryKey = renewed.lock.wrappedRecoveryKey
  return renewed.recoveryKey
}

function replace(entry: Entry) {
  if (state.status !== "open") return
  const others = state.entries.filter((other) => other.id !== entry.id)
  set({ status: "open", entries: [...others, entry] })
}

function patch(id: string, change: Partial<Entry> | null) {
  if (state.status !== "open") return
  set({
    status: "open",
    entries: state.entries.flatMap((entry) => (entry.id !== id ? [entry] : change ? [{ ...entry, ...change }] : [])),
  })
}

/** Saves a new item (no `entry`) or a change to one. */
export async function save(entry: Entry | null, item: VaultItem) {
  const vaultId = entry?.vaultId ?? vaultKeys.keys().next().value
  const key = vaultId && vaultKeys.get(vaultId)
  if (!vaultId || !key) throw new Error("Locked")
  const id = entry?.id ?? crypto.randomUUID()
  const revision = (entry?.revision ?? 0) + 1
  try {
    const saved = await api<{ item: SealedItem }>(`/items/${id}`, {
      method: "PUT",
      body: { vaultId, revision, data: sealItem(key, vaultId, id, revision, item) },
    })
    const next = open(saved.item)
    replace(next)
    return next
  } catch (error) {
    if (error instanceof ApiError && error.status === 423) lock()
    if (error instanceof ApiError && error.status === 409 && error.body?.item) {
      replace(open(error.body.item as SealedItem))
      throw new ConflictError(error.message)
    }
    throw error
  }
}

export async function trash(id: string) {
  await api(`/items/${id}/trash`, { method: "POST" })
  patch(id, { deletedAt: new Date().toISOString() })
}

export async function restore(id: string) {
  await api(`/items/${id}/restore`, { method: "POST" })
  patch(id, { deletedAt: null })
}

/** For good; only from the bin. */
export async function remove(id: string) {
  await api(`/items/${id}`, { method: "DELETE" })
  patch(id, null)
}

// ─── Opening the browser extension along with this app ─────────────────────

/**
 * In the Even desktop app, an open vault can open the Even browser extension on
 * the same computer too (vault-core bridge.ts has how). Off until the person
 * switches it on, in the vault's security settings.
 */
const BRIDGE_KEY = "even.vault.bridge"
let applyBridge: ((enabled: boolean) => void) | null = null

/** Whether this is an app that can pass its open vault on (the desktop app). */
export const bridgeAvailable = () => applyBridge !== null

export function bridgeEnabled() {
  try {
    return localStorage.getItem(BRIDGE_KEY) === "1"
  } catch {
    return false
  }
}

export function setBridgeEnabled(enabled: boolean) {
  try {
    if (enabled) localStorage.setItem(BRIDGE_KEY, "1")
    else localStorage.removeItem(BRIDGE_KEY)
  } catch {
    // Stays for this session only.
  }
  applyBridge?.(enabled)
}

/** The desktop app says how it switches its side on and off, and hears the choice made before. */
export function provideBridge(apply: (enabled: boolean) => void) {
  applyBridge = apply
  apply(bridgeEnabled())
}

/** The extension asks, through the desktop app, whether the vault is open, or for its keys. */
export async function answerBridge(input: unknown): Promise<BridgeAnswer> {
  const request = bridgeRequestSchema.safeParse(input)
  if (!request.success || !bridgeEnabled()) return { open: false, reason: "off" }
  if (!userId || request.data.userId !== userId) return { open: false, reason: "other-account" }
  if (!accountKey) return { open: false, reason: "locked" }
  if (request.data.type === "status") return { open: true }
  try {
    // This session proved the master password; it vouches for the extension's, once.
    await api("/unlock/share", { method: "POST", body: { grant: request.data.grant } })
  } catch (error) {
    if (error instanceof ApiError && error.status === 423) lock()
    return { open: false, reason: "locked" }
  }
  if (!accountKey) return { open: false, reason: "locked" }
  // Used through the extension counts as used.
  touch()
  const vaults = Object.fromEntries(Array.from(vaultKeys, ([id, key]) => [id, toBase64(key)]))
  return { open: true, ...sealForBridge(request.data.publicKey, { userId, vaultKeys: vaults }) }
}

// ─── Locking by itself ──────────────────────────────────────────────────────

const AUTO_LOCK_KEY = "even.vault.autolock"
export const AUTO_LOCK_CHOICES = [5, 15, 60, 240] as const
export type AutoLockMinutes = (typeof AUTO_LOCK_CHOICES)[number]

export function autoLockMinutes(): AutoLockMinutes {
  try {
    const stored = Number(localStorage.getItem(AUTO_LOCK_KEY))
    if ((AUTO_LOCK_CHOICES as readonly number[]).includes(stored)) return stored as AutoLockMinutes
  } catch {
    // The default.
  }
  return 15
}

export function setAutoLockMinutes(minutes: AutoLockMinutes) {
  try {
    localStorage.setItem(AUTO_LOCK_KEY, String(minutes))
  } catch {
    // Stays for this session only.
  }
  touch()
}

let lastUse = Date.now()
/** Something was done in the vault: the time until it locks starts again. */
export function touch() {
  lastUse = Date.now()
}

if (typeof window !== "undefined") {
  // Checked against the clock, not counted with a timer: a laptop that slept
  // through the time limit locks the moment it wakes.
  const check = () => {
    if (accountKey && Date.now() - lastUse > autoLockMinutes() * 60_000) lock()
  }
  setInterval(check, 10_000)
  document.addEventListener("visibilitychange", check)
  window.addEventListener("focus", check)
}
