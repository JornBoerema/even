import { x25519 } from "@noble/curves/ed25519.js"
import { hkdf } from "@noble/hashes/hkdf.js"
import { sha256 } from "@noble/hashes/sha2.js"
import { z } from "zod"
import { fromBase64, fromUtf8, randomBytes, toBase64, utf8, wipe } from "./bytes"
import { KEY_LENGTH, open, seal } from "./seal"

/**
 * An open vault passed on from the Even desktop app to the browser extension on
 * the same computer, so one master password opens both.
 *
 * Between the two sit the browser, a helper process and a socket. None of them
 * sees the keys: the extension sends a one-time public key, the app answers with
 * its own and with the vault's keys sealed for that pair alone. A key agreement
 * without a signature doesn't say who is on the other end; that is checked
 * outside this file (the app checks the helper, the helper checks the browser,
 * the browser vouches for the extension).
 *
 * Passing keys on is not enough to read anything: the API hands sealed items only
 * to a session that proved the master password. So the extension also makes up a
 * one-time token and sends its hash along; the app, whose session is proven,
 * registers that hash with the API, and the extension redeems the token itself.
 * The token never leaves the extension except to the API.
 */

const key = z.string().regex(/^[A-Za-z0-9+/]{43}=$/)

export const bridgeRequestSchema = z.discriminatedUnion("type", [
  /** Is the app's vault open, for this person? Asked now and then, to lock along with it. */
  z.object({ type: z.literal("status"), userId: z.string().min(1).max(200) }),
  z.object({
    type: z.literal("unlock"),
    userId: z.string().min(1).max(200),
    /** The extension's one-time public key. */
    publicKey: key,
    /** SHA-256 of the extension's one-time token for the API. */
    grant: key,
  }),
])
export type BridgeRequest = z.infer<typeof bridgeRequestSchema>

export type BridgeAnswer =
  /** `off`: not switched on in the app. `unreachable`: the app isn't running, or didn't answer. */
  | { open: false; reason: "locked" | "off" | "other-account" | "unreachable" }
  | { open: true; publicKey?: string; box?: string }

/** What is passed on: the keys of the person's vaults, base64 per vault id. */
export type BridgePayload = { userId: string; vaultKeys: Record<string, string> }
const payloadSchema = z.object({ userId: z.string(), vaultKeys: z.record(z.string(), key) })

const CONTEXT = "even-vault/v1/bridge"

/** The key both ends arrive at; bound to both public keys, so it fits this exchange only. */
function sharedKey(secret: Uint8Array, theirs: Uint8Array, asker: Uint8Array, answerer: Uint8Array) {
  const shared = x25519.getSharedSecret(secret, theirs)
  const out = hkdf(sha256, shared, new Uint8Array([...asker, ...answerer]), utf8(CONTEXT), KEY_LENGTH)
  wipe(shared)
  return out
}

/** The extension's half: a one-time key pair, and a one-time token with its hash. */
export function newBridgeExchange() {
  const secret = x25519.utils.randomSecretKey()
  const token = randomBytes(32)
  return { secret, publicKey: toBase64(x25519.getPublicKey(secret)), token: toBase64(token), grant: toBase64(sha256(token)) }
}

/** The app's half: seals the payload for the extension's one-time key. */
export function sealForBridge(askerPublicKey: string, payload: BridgePayload) {
  const asker = fromBase64(askerPublicKey)
  const secret = x25519.utils.randomSecretKey()
  const mine = x25519.getPublicKey(secret)
  const shared = sharedKey(secret, asker, asker, mine)
  wipe(secret)
  const box = seal(shared, utf8(JSON.stringify(payload)), CONTEXT)
  wipe(shared)
  return { publicKey: toBase64(mine), box }
}

/** The extension opens what the app sealed for it. Throws when it isn't for this exchange. */
export function openFromBridge(secret: Uint8Array, answererPublicKey: string, box: string): BridgePayload {
  const answerer = fromBase64(answererPublicKey)
  const mine = x25519.getPublicKey(secret)
  const shared = sharedKey(secret, answerer, mine, answerer)
  try {
    return payloadSchema.parse(JSON.parse(fromUtf8(open(shared, box, CONTEXT))))
  } finally {
    wipe(shared)
  }
}
