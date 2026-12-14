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

export const kdfSchema = z.object({
  alg: z.literal("argon2id"),
  m: z.number().int().min(19456).max(1048576),
  t: z.number().int().min(2).max(16),
  p: z.number().int().min(1).max(4),
  salt: z.string().regex(/^[A-Za-z0-9+/]{22}==$/),
})

export const passwordLockSchema = z.object({
  kdf: kdfSchema,
  authKey: key,
  wrappedAccountKey: sealed(200),
})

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

export type Setup = z.infer<typeof setupSchema>

/** What the API answers. */
export type AccountState = { exists: false } | { exists: true; unlocked: boolean; kdf: z.infer<typeof kdfSchema> }

export type Unlocked = {
  wrappedAccountKey: string
  wrappedRecoveryKey: string
  publicKey: string
  wrappedPrivateKey: string
  vaults: { id: string; wrappedKey: string; keyKind: string }[]
}

export type SealedItem = {
  id: string
  vaultId: string
  revision: number
  data: string
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}
