import { hmac } from "@noble/hashes/hmac.js"
import { sha1 } from "@noble/hashes/legacy.js"
import { sha256, sha512 } from "@noble/hashes/sha2.js"

/** Two-factor codes (TOTP, RFC 6238), worked out on the device from a secret kept in the vault. */

export type TotpConfig = {
  secret: Uint8Array
  algorithm: "SHA1" | "SHA256" | "SHA512"
  digits: number
  period: number
}

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"

function fromBase32(text: string) {
  const clean = text.toUpperCase().replace(/[\s-]/g, "").replace(/=+$/, "")
  if (!clean) return null
  const out: number[] = []
  let buffer = 0
  let bits = 0
  for (const char of clean) {
    const value = BASE32.indexOf(char)
    if (value < 0) return null
    buffer = (buffer << 5) | value
    bits += 5
    if (bits >= 8) {
      bits -= 8
      out.push((buffer >> bits) & 255)
      buffer &= (1 << bits) - 1
    }
  }
  return out.length ? Uint8Array.from(out) : null
}

/** Reads an otpauth:// address or a bare base32 secret; null when it is neither. */
export function parseTotp(value: string): TotpConfig | null {
  const text = value.trim()
  if (!text) return null
  if (!/^otpauth:\/\//i.test(text)) {
    const secret = fromBase32(text)
    return secret && { secret, algorithm: "SHA1", digits: 6, period: 30 }
  }
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return null
  }
  if (url.hostname.toLowerCase() !== "totp") return null
  const secret = fromBase32(url.searchParams.get("secret") ?? "")
  const algorithm = (url.searchParams.get("algorithm") ?? "SHA1").toUpperCase()
  const digits = Number(url.searchParams.get("digits") ?? 6)
  const period = Number(url.searchParams.get("period") ?? 30)
  if (!secret) return null
  if (algorithm !== "SHA1" && algorithm !== "SHA256" && algorithm !== "SHA512") return null
  if (!Number.isInteger(digits) || digits < 6 || digits > 8) return null
  if (!Number.isInteger(period) || period < 5 || period > 300) return null
  return { secret, algorithm, digits, period }
}

/** Whom an otpauth:// address says it is for: the site, and your name there. Empty when it doesn't say. */
export function totpAbout(value: string): { issuer: string; account: string } {
  try {
    const url = new URL(value.trim())
    const label = decodeURIComponent(url.pathname.replace(/^\/+/, ""))
    const at = label.indexOf(":")
    const issuer = url.searchParams.get("issuer") || (at < 0 ? "" : label.slice(0, at))
    return { issuer: issuer.trim(), account: label.slice(at + 1).trim() }
  } catch {
    return { issuer: "", account: "" }
  }
}

const HASHES = { SHA1: sha1, SHA256: sha256, SHA512: sha512 }

/** The code for a moment in time (milliseconds), and how long it stays good. */
export function totpCode(config: TotpConfig, now = Date.now()) {
  const seconds = Math.floor(now / 1000)
  const counter = Math.floor(seconds / config.period)
  const message = new Uint8Array(8)
  new DataView(message.buffer).setBigUint64(0, BigInt(counter))
  const mac = hmac(HASHES[config.algorithm], config.secret, message)
  const offset = mac[mac.length - 1] & 15
  const binary =
    ((mac[offset] & 127) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3]
  return {
    code: String(binary % 10 ** config.digits).padStart(config.digits, "0"),
    secondsLeft: config.period - (seconds % config.period),
  }
}
