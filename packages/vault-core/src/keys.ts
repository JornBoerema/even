import { x25519 } from "@noble/curves/ed25519.js"
import { argon2idAsync } from "@noble/hashes/argon2.js"
import { hkdf } from "@noble/hashes/hkdf.js"
import { sha256 } from "@noble/hashes/sha2.js"
import { fromBase64, randomBytes, toBase64, utf8, wipe } from "./bytes"
import { formatRecoveryKey, newRecoverySecret } from "./recovery"
import { KEY_LENGTH, open, seal } from "./seal"

/**
 * The keys of a vault account, and how they hang together:
 *
 *   master password ──Argon2id──▶ master key ──HKDF──▶ wrap key  (opens the account key)
 *                                                  └──▶ auth key  (proves the password to the API)
 *   recovery key ─────────────────────────HKDF──▶ wrap key and auth key of its own
 *   account key (random)  opens: the private key, each vault's key, the recovery key
 *   vault key (random)    opens: the items in that vault
 *
 * The API stores the sealed keys and a hash of each auth key. It never sees the master
 * password, the recovery key, the master key or anything they open. The auth key is a
 * separate branch of the master key: knowing it (or its hash) does not help to open
 * the account key.
 *
 * The key pair (X25519) is for sharing vaults later: a vault's key can then be sealed
 * to a member's public key. Until then nothing depends on it.
 */

export type KdfParams = {
  alg: "argon2id"
  /** Memory in KiB. */
  m: number
  /** Passes. */
  t: number
  /** Lanes. */
  p: number
  /** Base64, 16 bytes. */
  salt: string
}

/** 64 MiB and 3 passes: well above OWASP's minimum (19 MiB, 2 passes). */
export const KDF_DEFAULTS = { alg: "argon2id", m: 65536, t: 3, p: 1 } as const

/** What a client accepts from the API, so a tampered answer can't weaken or stall the derivation. */
export function validKdf(kdf: KdfParams) {
  return (
    kdf.alg === "argon2id" &&
    Number.isInteger(kdf.m) && kdf.m >= 19456 && kdf.m <= 1048576 &&
    Number.isInteger(kdf.t) && kdf.t >= 2 && kdf.t <= 16 &&
    Number.isInteger(kdf.p) && kdf.p >= 1 && kdf.p <= 4 &&
    /^[A-Za-z0-9+/]{22}==$/.test(kdf.salt)
  )
}

const info = (purpose: string) => utf8(`even-vault/v1/${purpose}`)
const branch = (key: Uint8Array, purpose: string) =>
  hkdf(sha256, key, undefined, info(purpose), KEY_LENGTH)

export type DerivedKeys = { wrapKey: Uint8Array; authKey: Uint8Array }

/** The slow step, on purpose: every guess at a password costs this much. */
export async function deriveFromPassword(password: string, kdf: KdfParams): Promise<DerivedKeys> {
  if (!validKdf(kdf)) throw new Error("Unsupported key derivation")
  const masterKey = await argon2idAsync(utf8(password.normalize("NFKC")), fromBase64(kdf.salt), {
    m: kdf.m,
    t: kdf.t,
    p: kdf.p,
    dkLen: KEY_LENGTH,
  })
  const keys = { wrapKey: branch(masterKey, "password-wrap"), authKey: branch(masterKey, "password-auth") }
  wipe(masterKey)
  return keys
}

/** The recovery key is random already, so it needs no slow step. */
export function deriveFromRecovery(secret: Uint8Array): DerivedKeys {
  return { wrapKey: branch(secret, "recovery-wrap"), authKey: branch(secret, "recovery-auth") }
}

/** Where each sealed key belongs; part of what is checked when it is opened. */
const context = {
  accountKeyByPassword: (userId: string) => `account-key/password/${userId}`,
  accountKeyByRecovery: (userId: string) => `account-key/recovery/${userId}`,
  privateKey: (userId: string) => `private-key/${userId}`,
  recoveryKey: (userId: string) => `recovery-key/${userId}`,
  vaultKey: (userId: string, vaultId: string) => `vault-key/${userId}/${vaultId}`,
}

/** What the API keeps for the master password. All of it is replaced when the password changes. */
export type PasswordLock = {
  kdf: KdfParams
  /** Base64. The API stores only a hash of it. */
  authKey: string
  wrappedAccountKey: string
}

/** What the API keeps for the recovery key. */
export type RecoveryLock = {
  authKey: string
  wrappedAccountKey: string
  /** The recovery key itself, sealed with the account key: an unlocked vault can show it again. */
  wrappedRecoveryKey: string
}

export type NewAccount = {
  password: PasswordLock
  recovery: RecoveryLock
  publicKey: string
  wrappedPrivateKey: string
  /** For the person, once: "ABCD-EFGH-…". Never sent anywhere. */
  recoveryKey: string
  /** Stays on the device, in memory. */
  accountKey: Uint8Array
}

async function passwordLock(userId: string, password: string, accountKey: Uint8Array): Promise<PasswordLock> {
  const kdf: KdfParams = { ...KDF_DEFAULTS, salt: toBase64(randomBytes(16)) }
  const keys = await deriveFromPassword(password, kdf)
  const lock = {
    kdf,
    authKey: toBase64(keys.authKey),
    wrappedAccountKey: seal(keys.wrapKey, accountKey, context.accountKeyByPassword(userId)),
  }
  wipe(keys.wrapKey, keys.authKey)
  return lock
}

function recoveryLock(userId: string, accountKey: Uint8Array) {
  const secret = newRecoverySecret()
  const keys = deriveFromRecovery(secret)
  const lock: RecoveryLock = {
    authKey: toBase64(keys.authKey),
    wrappedAccountKey: seal(keys.wrapKey, accountKey, context.accountKeyByRecovery(userId)),
    wrappedRecoveryKey: seal(accountKey, secret, context.recoveryKey(userId)),
  }
  const recoveryKey = formatRecoveryKey(secret)
  wipe(keys.wrapKey, keys.authKey, secret)
  return { lock, recoveryKey }
}

/** Sets a vault account up: new keys, sealed under a new master password and a new recovery key. */
export async function createAccount(userId: string, password: string): Promise<NewAccount> {
  const accountKey = randomBytes(KEY_LENGTH)
  const privateKey = x25519.utils.randomSecretKey()
  const recovery = recoveryLock(userId, accountKey)
  const account = {
    password: await passwordLock(userId, password, accountKey),
    recovery: recovery.lock,
    publicKey: toBase64(x25519.getPublicKey(privateKey)),
    wrappedPrivateKey: seal(accountKey, privateKey, context.privateKey(userId)),
    recoveryKey: recovery.recoveryKey,
    accountKey,
  }
  wipe(privateKey)
  return account
}

/** Opens the account key with keys derived from the master password. Throws SealError on a wrong password. */
export function openAccountKey(userId: string, wrapKey: Uint8Array, wrappedAccountKey: string) {
  return open(wrapKey, wrappedAccountKey, context.accountKeyByPassword(userId))
}

/** The same, with the recovery key. */
export function openAccountKeyByRecovery(userId: string, wrapKey: Uint8Array, wrappedAccountKey: string) {
  return open(wrapKey, wrappedAccountKey, context.accountKeyByRecovery(userId))
}

/** A new master password over the same account key: the vaults and items stay as they are. */
export function changePassword(userId: string, newPassword: string, accountKey: Uint8Array) {
  return passwordLock(userId, newPassword, accountKey)
}

/** A new recovery key; the old one stops working once the API has this. */
export function renewRecoveryKey(userId: string, accountKey: Uint8Array) {
  return recoveryLock(userId, accountKey)
}

/** Shows the recovery key of an unlocked vault again. */
export function readRecoveryKey(userId: string, accountKey: Uint8Array, wrappedRecoveryKey: string) {
  const secret = open(accountKey, wrappedRecoveryKey, context.recoveryKey(userId))
  const text = formatRecoveryKey(secret)
  wipe(secret)
  return text
}

/** A key for a new vault, sealed for its owner. */
export function createVaultKey(userId: string, vaultId: string, accountKey: Uint8Array) {
  const vaultKey = randomBytes(KEY_LENGTH)
  return { vaultKey, wrappedKey: seal(accountKey, vaultKey, context.vaultKey(userId, vaultId)) }
}

export function openVaultKey(userId: string, vaultId: string, accountKey: Uint8Array, wrappedKey: string) {
  return open(accountKey, wrappedKey, context.vaultKey(userId, vaultId))
}
