import { sha256 } from "@noble/hashes/sha2.js"
import { concat, equalBytes, randomBytes, utf8 } from "./bytes"
import { fromGroups, toGroups } from "./groups"

/**
 * The secret key: 144 random bits made on the device, the second half of what opens a
 * vault that has its own lock (keys.ts). The master password is the half a person
 * remembers; this is the half a device keeps. A new device needs both, so a guessed or
 * leaked master password alone opens nothing, and neither does anything the API stores.
 *
 * The API never gets it. It is written as 8 groups of 4 characters (the recovery key
 * has 10, so one can't be taken for the other); the last two bytes are a check on
 * typing mistakes.
 */

export const SECRET_KEY_LENGTH = 18
const CHECK_LENGTH = 2

function checksum(secret: Uint8Array) {
  return sha256(concat(utf8("even-vault/v2/secret-key-check"), secret)).subarray(0, CHECK_LENGTH)
}

export function newSecretKey() {
  return randomBytes(SECRET_KEY_LENGTH)
}

/** "ABCD-EFGH-…": what the person keeps for their next device. */
export function formatSecretKey(secret: Uint8Array) {
  if (secret.length !== SECRET_KEY_LENGTH) throw new Error("A secret key is 18 bytes")
  return toGroups(concat(secret, checksum(secret)))
}

/** Reads a typed secret key; null when it can't be one (wrong length, a typo, a recovery key). */
export function parseSecretKey(typed: string) {
  const bytes = fromGroups(typed, SECRET_KEY_LENGTH + CHECK_LENGTH)
  if (!bytes) return null
  const secret = bytes.subarray(0, SECRET_KEY_LENGTH)
  return equalBytes(checksum(secret), bytes.subarray(SECRET_KEY_LENGTH)) ? secret.slice() : null
}
