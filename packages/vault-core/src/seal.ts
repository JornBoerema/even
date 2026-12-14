import { xchacha20poly1305 } from "@noble/ciphers/chacha.js"
import { concat, fromBase64, randomBytes, toBase64, utf8 } from "./bytes"

/**
 * Sealing: XChaCha20-Poly1305 with a random 192-bit nonce, which is safe to pick at
 * random for any number of messages under one key.
 *
 * A sealed value is base64 of: version (1 byte) | nonce (24) | ciphertext and tag.
 * `context` says what the value is and where it belongs ("item/<vault>/<id>/<revision>").
 * It is checked on opening, so a server can't hand back one sealed value in the
 * place of another, or an old revision as the newest.
 */

const VERSION = 1
const NONCE_LENGTH = 24
export const KEY_LENGTH = 32

/** Opening failed: the wrong key, the wrong place, or the value was changed. */
export class SealError extends Error {
  constructor() {
    super("Could not open sealed value")
    this.name = "SealError"
  }
}

function checkKey(key: Uint8Array) {
  if (key.length !== KEY_LENGTH) throw new Error("A key is 32 bytes")
}

export function seal(key: Uint8Array, plaintext: Uint8Array, context: string) {
  checkKey(key)
  const nonce = randomBytes(NONCE_LENGTH)
  const ciphertext = xchacha20poly1305(key, nonce, utf8(context)).encrypt(plaintext)
  return toBase64(concat(Uint8Array.of(VERSION), nonce, ciphertext))
}

export function open(key: Uint8Array, sealed: string, context: string) {
  checkKey(key)
  let bytes: Uint8Array
  try {
    bytes = fromBase64(sealed)
  } catch {
    throw new SealError()
  }
  if (bytes.length < 1 + NONCE_LENGTH + 16 || bytes[0] !== VERSION) throw new SealError()
  const nonce = bytes.subarray(1, 1 + NONCE_LENGTH)
  try {
    return xchacha20poly1305(key, nonce, utf8(context)).decrypt(bytes.subarray(1 + NONCE_LENGTH))
  } catch {
    throw new SealError()
  }
}
