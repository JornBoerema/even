import { sha256 } from "@noble/hashes/sha2.js"
import { concat, equalBytes, randomBytes } from "./bytes"
import { fromGroups, toGroups } from "./groups"

/**
 * The recovery key: 184 random bits, shown once to print or keep. It opens the vault
 * when the master password is forgotten. Written as 10 groups of 4 characters
 * (Crockford base32: no I, L, O or U); the last two bytes are a check on typing mistakes.
 */

const SECRET_LENGTH = 23
const CHECK_LENGTH = 2

function checksum(secret: Uint8Array) {
  return sha256(concat(new TextEncoder().encode("even-vault/v1/recovery-check"), secret)).subarray(0, CHECK_LENGTH)
}

export function newRecoverySecret() {
  return randomBytes(SECRET_LENGTH)
}

/** "ABCD-EFGH-…": what the person prints. */
export function formatRecoveryKey(secret: Uint8Array) {
  if (secret.length !== SECRET_LENGTH) throw new Error("A recovery secret is 23 bytes")
  return toGroups(concat(secret, checksum(secret)))
}

/** Reads a typed recovery key; null when it can't be one (wrong length, a typo). */
export function parseRecoveryKey(typed: string) {
  const bytes = fromGroups(typed, SECRET_LENGTH + CHECK_LENGTH)
  if (!bytes) return null
  const secret = bytes.subarray(0, SECRET_LENGTH)
  return equalBytes(checksum(secret), bytes.subarray(SECRET_LENGTH)) ? secret.slice() : null
}
