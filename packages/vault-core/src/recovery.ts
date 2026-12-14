import { sha256 } from "@noble/hashes/sha2.js"
import { concat, equalBytes, randomBytes } from "./bytes"

/**
 * The recovery key: 184 random bits, shown once to print or keep. It opens the vault
 * when the master password is forgotten. Written as 10 groups of 4 characters
 * (Crockford base32: no I, L, O or U); the last two bytes are a check on typing mistakes.
 */

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
const SECRET_LENGTH = 23
const CHECK_LENGTH = 2

function checksum(secret: Uint8Array) {
  return sha256(concat(new TextEncoder().encode("even-vault/v1/recovery-check"), secret)).subarray(0, CHECK_LENGTH)
}

function encode(bytes: Uint8Array) {
  let out = ""
  let buffer = 0
  let bits = 0
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte
    bits += 8
    while (bits >= 5) {
      bits -= 5
      out += ALPHABET[(buffer >> bits) & 31]
    }
    buffer &= (1 << bits) - 1
  }
  return out
}

export function newRecoverySecret() {
  return randomBytes(SECRET_LENGTH)
}

/** "ABCD-EFGH-…": what the person prints. */
export function formatRecoveryKey(secret: Uint8Array) {
  if (secret.length !== SECRET_LENGTH) throw new Error("A recovery secret is 23 bytes")
  const text = encode(concat(secret, checksum(secret)))
  return text.match(/.{4}/g)!.join("-")
}

/** Reads a typed recovery key; null when it can't be one (wrong length, a typo). */
export function parseRecoveryKey(typed: string) {
  const text = typed
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1")
  if (text.length !== 40) return null
  const bytes = new Uint8Array(SECRET_LENGTH + CHECK_LENGTH)
  let buffer = 0
  let bits = 0
  let at = 0
  for (const char of text) {
    const value = ALPHABET.indexOf(char)
    if (value < 0) return null
    buffer = (buffer << 5) | value
    bits += 5
    if (bits >= 8) {
      bits -= 8
      bytes[at++] = (buffer >> bits) & 255
      buffer &= (1 << bits) - 1
    }
  }
  const secret = bytes.subarray(0, SECRET_LENGTH)
  return equalBytes(checksum(secret), bytes.subarray(SECRET_LENGTH)) ? secret.slice() : null
}
