import { z } from "zod"

/**
 * What goes between a device and the API. Sealed values and auth keys only: there
 * is no field here for a password, a title or a web address, and none may be added.
 */

/** A sealed value: base64, at least a version, a nonce and a tag. */
const sealed = (max: number) =>
  z.string().min(56).max(max).regex(/^[A-Za-z0-9+/]+={0,2}$/)

/** 32 bytes in base64. */
const key = z.string().regex(/^[A-Za-z0-9+/]{43}=$/)
const id = z.uuid()

/** 64 MiB and 3 passes: well above OWASP's minimum (19 MiB, 2 passes). */
export const KDF_DEFAULTS = { alg: "argon2id", m: 65536, t: 3, p: 1 } as const

export const kdfSchema = z.object({
  alg: z.literal("argon2id"),
  m: z.number().int().min(19456).max(1048576),
  t: z.number().int().min(2).max(16),
  p: z.number().int().min(1).max(4),
  salt: z.string().regex(/^[A-Za-z0-9+/]{22}==$/),
  /** 2: a vault with its own lock, whose master key is mixed with the secret key (keys.ts). */
  v: z.literal(2).optional(),
})

export const passwordLockSchema = z
  .object({
    kdf: kdfSchema,
    authKey: key,
    wrappedAccountKey: sealed(200),
    /** The secret key, sealed with the account key: there with kdf.v = 2, and only then. */
    wrappedSecretKey: sealed(200).optional(),
  })
  .refine((lock) => (lock.kdf.v === 2) === (lock.wrappedSecretKey !== undefined))

export const recoveryLockSchema = z.object({
  authKey: key,
  wrappedAccountKey: sealed(200),
  wrappedRecoveryKey: sealed(200),
})

export const setupSchema = z.object({
  password: passwordLockSchema,
  recovery: recoveryLockSchema,
  publicKey: key,
  wrappedPrivateKey: sealed(200),
  vault: z.object({ id, wrappedKey: sealed(200) }),
})

export const unlockSchema = z.object({ authKey: key })

/**
 * A vault's own lock: signing in to Even inloggen without an Even session. The e-mail
 * address says whose vault; the auth key proves the master password and the secret key
 * together (or, to recover, the recovery key).
 */
const email = z.string().trim().toLowerCase().min(3).max(254).regex(/^[^\s@]+@[^\s@]+$/)
export const signInStartSchema = z.object({ email })
export const signInSchema = z.object({ email, authKey: key })

/** An open vault passed on to another of the person's sessions on the same computer (bridge.ts). */
export const shareUnlockSchema = z.object({ grant: key })
export const sharedUnlockSchema = z.object({ token: key })

/** Proof for changing a lock: the auth key of the master password or of the recovery key. */
const proof = z.object({ by: z.enum(["password", "recovery"]), authKey: key })

export const changePasswordSchema = z.object({ proof, password: passwordLockSchema })
export const renewRecoverySchema = z.object({ proof, recovery: recoveryLockSchema })

/** An item with everything a person can put in it stays well under this. */
export const MAX_ITEM_LENGTH = 400_000
export const MAX_ITEMS = 10_000

export const saveItemSchema = z.object({
  vaultId: id,
  /** 1 for a new item, else one more than the revision this change was made on. */
  revision: z.number().int().min(1).max(2_000_000_000),
  data: sealed(MAX_ITEM_LENGTH),
})

/** How long a share link works, in hours: an hour, a day or a week. */
export const SHARE_HOURS = [1, 24, 168] as const

/** An item shared by a link (share.ts). The link's secret is not in here, only what is made from it. */
export const createShareSchema = z.object({
  id,
  vaultId: id,
  /** Proves that someone has the whole link. */
  authKey: key,
  /** The copy that is shared, sealed under the link's key. */
  data: sealed(MAX_ITEM_LENGTH),
  /** Which item it is a copy of, sealed under the vault's key: for the list of links of who shared it. */
  about: sealed(2000),
  hours: z.literal(SHARE_HOURS),
  once: z.boolean(),
})
export const openShareSchema = z.object({ authKey: key })

export type Setup = z.infer<typeof setupSchema>

/** What the API answers. */
export type AccountState = { exists: false } | { exists: true; unlocked: boolean; kdf: z.infer<typeof kdfSchema> }

export type Unlocked = {
  wrappedAccountKey: string
  wrappedRecoveryKey: string
  /** Only for a vault with its own lock. */
  wrappedSecretKey?: string
  publicKey: string
  wrappedPrivateKey: string
  vaults: { id: string; wrappedKey: string; keyKind: string }[]
}

/** How the master key of this e-mail address's vault is derived; made up when there is no such vault. */
export type SignInStart = { kdf: z.infer<typeof kdfSchema> }

/** Signed in through the vault's own lock: a token for this device, and the open answer. */
export type SignedIn = Unlocked & { token: string; user: { id: string; email: string } }

/** A share link, as who made it sees it. The link itself can't be shown again. */
export type SharedLink = {
  id: string
  vaultId: string
  about: string
  once: boolean
  opens: number
  openedAt: string | null
  createdAt: string
  expiresAt: string
}

/** What opening a share link answers. */
export type OpenedShare = { data: string; once: boolean; expiresAt: string }

export type SealedItem = {
  id: string
  vaultId: string
  revision: number
  data: string
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}
