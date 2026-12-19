import { x25519 } from "@noble/curves/ed25519.js"
import { hkdf } from "@noble/hashes/hkdf.js"
import { sha256 } from "@noble/hashes/sha2.js"
import { z } from "zod"
import { fromBase64, fromUtf8, toBase64, utf8, wipe } from "./bytes"
import { itemSchema, type VaultItem } from "./items"
import { KEY_LENGTH, open, seal } from "./seal"

/**
 * What the browser extension and the Even inloggen app on the same computer say
 * to each other (apps/vault-desktop/core/src/browser.rs is the app's half).
 *
 * The extension has no lock of its own and never talks to the API: it shows what
 * the app's open vault holds, and asks the app to save. No key of the vault
 * leaves the app, nor a passkey's: the app signs in with those.
 *
 * Between the two sit the browser, a helper process and a socket. None of them
 * reads what passes: the extension sends a one-time public key, the app answers
 * with its own, and from then on every question and answer is sealed with the
 * key both arrive at. A key agreement without a signature doesn't say who is on
 * the other end; that is checked outside this file (the app checks the helper,
 * the helper checks the browser, the browser vouches for the extension).
 */

/** Named in every message; another version is not answered. */
export const LINK_VERSION = 2

const CONTEXT = "even-vault/v2/browser"
const ASK = `${CONTEXT}/ask`
const ANSWER = `${CONTEXT}/answer`

const key = z.string().regex(/^[A-Za-z0-9+/]{43}=$/)

/**
 * How the app's vault is. `none`: the app has no vault on this computer yet.
 * `off`: the link is switched off in the app. `unreachable`: the app isn't
 * running, or didn't answer. `missing`: the browser doesn't know the app at all.
 */
export type LinkState = "open" | "locked" | "none" | "off" | "unreachable" | "missing"

/** What goes to the app, readable by what sits in between: no secrets. */
export type LinkRequest =
  /** Starts a conversation: the extension's one-time public key. */
  | { v: 2; type: "hello"; publicKey: string }
  /** How is the vault? `used`: the person is using it here, so it should not lock by itself. */
  | { v: 2; type: "status"; used?: boolean }
  /** Bring the app to the front: to unlock it, or to look something up. */
  | { v: 2; type: "show" }
  /** Lock the app's vault, and this with it. */
  | { v: 2; type: "lock" }
  /** A sealed question (`LinkAsk`), in the conversation `talk`: the app's public key from `hello`. */
  | { v: 2; type: "ask"; talk: string; box: string }

const linkAnswerSchema = z.object({
  v: z.literal(LINK_VERSION),
  state: z.enum(["open", "locked", "none", "off", "unreachable"]),
  /** Whose vault, when the app has one. */
  user: z.object({ id: z.string().min(1).max(200), email: z.string().max(500) }).optional(),
  /** Changes whenever the vault's items do. */
  stamp: z.string().max(100).optional(),
  /** The app's one-time public key, answering `hello`. */
  publicKey: key.optional(),
  /** A sealed answer. */
  box: z.string().optional(),
  /** The app no longer knows this conversation (it was restarted): say hello again. */
  again: z.boolean().optional(),
})
export type LinkAnswer = z.infer<typeof linkAnswerSchema>

/** What the app said, or null when that is not an answer of this version. */
export const readLinkAnswer = (value: unknown): LinkAnswer | null => linkAnswerSchema.safeParse(value).data ?? null

/** The sealed questions. */
export type LinkAsk =
  /** The items, a page at a time. `fresh`: read them from the API again first. */
  | { type: "items"; after: number; fresh: boolean }
  /** Save a new item (`id` null), or a change to one. */
  | { type: "save"; id: string | null; item: VaultItem }
  /** Make a passkey and save it in the login `item`, or in a new one (null). */
  | ({ type: "passkey-create"; item: string | null } & PasskeyCreate)
  /** Sign in with a passkey of the login `item`. */
  | ({ type: "passkey-get"; item: string; credentialId: string } & PasskeyGet)

/** What a site asks when it wants a passkey made. `origin` is what the browser says the page is; bytes are base64url. */
export type PasskeyCreate = {
  origin: string
  rpId: string
  rpName: string
  userId: string
  userName: string
  userDisplayName: string
  challenge: string
}
/** What a site asks when someone signs in with a passkey. */
export type PasskeyGet = { origin: string; rpId: string; challenge: string }

const entrySchema = z.object({
  id: z.string().min(1).max(200),
  vaultId: z.string().min(1).max(200),
  revision: z.number().int().positive(),
  updatedAt: z.string().max(100),
  /** Null: an item the app could not open. One this side doesn't know the shape of counts the same. */
  item: itemSchema.nullable().catch(null),
})
/** An item of the vault, opened by the app. */
export type LinkEntry = z.infer<typeof entrySchema>

export const itemsAnswerSchema = z.object({ entries: z.array(entrySchema), next: z.number().int().positive().nullable() })
export const saveAnswerSchema = z.union([
  z.object({ entry: entrySchema }),
  /** `conflict`: changed elsewhere meanwhile. `too-long`: more than an item holds. */
  z.object({ error: z.enum(["conflict", "too-long", "failed"]) }),
])

/** `other-site`: the page may not use passkeys of the site it named. */
const passkeyError = z.object({ error: z.enum(["conflict", "too-long", "failed", "other-site"]) })
/** A new passkey as the site gets it. The app saved it first; its private key stays there. */
const createdSchema = z.object({
  credentialId: z.string(),
  clientDataJSON: z.string(),
  attestationObject: z.string(),
  authenticatorData: z.string(),
  publicKey: z.string(),
})
export type CreatedPasskey = z.infer<typeof createdSchema>
export const passkeyCreateAnswerSchema = z.union([z.object({ entry: entrySchema, passkey: createdSchema }), passkeyError])
/** Proof for the site that this is the account's passkey. */
const signedSchema = z.object({
  credentialId: z.string(),
  clientDataJSON: z.string(),
  authenticatorData: z.string(),
  signature: z.string(),
  userHandle: z.string(),
})
export type SignedPasskey = z.infer<typeof signedSchema>
export const passkeyGetAnswerSchema = z.union([z.object({ passkey: signedSchema }), passkeyError])

/** The key both ends arrive at; bound to both public keys, so it fits this exchange only. */
function sharedKey(secret: Uint8Array, theirs: Uint8Array, asker: Uint8Array, answerer: Uint8Array) {
  const shared = x25519.getSharedSecret(secret, theirs)
  const out = hkdf(sha256, shared, new Uint8Array([...asker, ...answerer]), utf8(CONTEXT), KEY_LENGTH)
  wipe(shared)
  return out
}

/** The extension's half of an exchange: a one-time key pair. */
export function newLinkExchange() {
  const secret = x25519.utils.randomSecretKey()
  return { secret, publicKey: toBase64(x25519.getPublicKey(secret)) }
}

/** The key for what follows, from the app's answer to `hello`. Throws when that is no key. */
export function linkKey(secret: Uint8Array, appPublicKey: string) {
  const answerer = fromBase64(key.parse(appPublicKey))
  return sharedKey(secret, answerer, x25519.getPublicKey(secret), answerer)
}

export const sealAsk = (linkKey: Uint8Array, ask: LinkAsk) => seal(linkKey, utf8(JSON.stringify(ask)), ASK)

/** Opens what the app sealed. Throws when it isn't for this conversation, or not what was asked. */
export function openAnswer<T>(linkKey: Uint8Array, box: string, schema: z.ZodType<T>): T {
  return schema.parse(JSON.parse(fromUtf8(open(linkKey, box, ANSWER))))
}

/**
 * The app's half. The app itself is Rust; this is here so the tests can be both
 * ends, and so what this side seals is what the Rust tests open.
 */
export function answerLinkExchange(askerPublicKey: string) {
  const asker = fromBase64(key.parse(askerPublicKey))
  const secret = x25519.utils.randomSecretKey()
  const mine = x25519.getPublicKey(secret)
  const linkKey = sharedKey(secret, asker, asker, mine)
  wipe(secret)
  return { publicKey: toBase64(mine), key: linkKey }
}
export const openAsk = (linkKey: Uint8Array, box: string) => JSON.parse(fromUtf8(open(linkKey, box, ASK))) as LinkAsk
export const sealAnswer = (linkKey: Uint8Array, answer: unknown) => seal(linkKey, utf8(JSON.stringify(answer)), ANSWER)
