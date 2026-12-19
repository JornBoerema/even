/**
 * Keys a person reads, prints and types: Crockford base32 (no I, L, O or U) in groups
 * of four, "ABCD-EFGH-…". Shared by the recovery key and the secret key.
 */

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

/** Bytes as groups of four characters. The length must come out in whole characters (a multiple of 5 bytes). */
export function toGroups(bytes: Uint8Array) {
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
  return out.match(/.{4}/g)!.join("-")
}

/** Reads what was typed, however it was typed; null when it can't be `length` bytes. */
export function fromGroups(typed: string, length: number) {
  const text = typed
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1")
  if (text.length * 5 !== length * 8) return null
  const bytes = new Uint8Array(length)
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
  return bytes
}
