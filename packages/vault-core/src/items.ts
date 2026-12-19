import { z } from "zod"
import { fromUtf8, utf8 } from "./bytes"
import { open, seal } from "./seal"

/**
 * What a vault holds. An item is sealed whole: its title and web addresses too, so
 * the API can't tell which sites someone has accounts on. The API sees an id, a
 * revision, times, and a length rounded up to a block.
 */

const text = (max: number) => z.string().max(max)

const field = z.object({
  label: text(200),
  value: text(10000),
  /** Shown as dots until asked for. */
  hidden: z.boolean(),
  /** "password", "url", "email", "phone" or "date" (YYYY-MM-DD). Left out for text; one this version doesn't know is text too. */
  kind: text(20).optional(),
})

export type Field = z.infer<typeof field>

/** What a field says, to show and to copy: a date day first, the rest as it is. */
export function fieldText({ kind, value }: Field) {
  const date = kind === "date" && /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  return date ? `${date[3]}-${date[2]}-${date[1]}` : value
}

/** A kept day (YYYY-MM-DD) as it is read: 31-12-2026. */
export const dayText = (value: string) => fieldText({ label: "", hidden: false, kind: "date", value })

/** A passkey of a login. The app makes and uses them (apps/vault-desktop/core/src/passkey.rs); bytes are base64url. */
const passkey = z.object({
  credentialId: text(1400),
  /** The site it is for: a host, without the scheme. */
  rpId: text(253),
  /** The site's own name for the account, handed back when signing in. */
  userHandle: text(100),
  userName: text(500).default(""),
  userDisplayName: text(500).default(""),
  /** The P-256 private key. Empty in what the browser extension gets: the app signs. */
  privateKey: text(100).default(""),
  createdAt: z.string(),
})

/** A service this login signs in with, instead of or beside a password. */
const signIn = z.object({
  /** A key of PROVIDERS (providers.ts), or of a newer version's. */
  provider: text(100),
  /** Which account there, if the person said so. */
  account: text(1000).default(""),
})

const pastPassword = z.object({ password: text(10000), until: z.string() })

const base = {
  title: text(500),
  notes: text(100000).default(""),
  fields: z.array(field).max(100).default([]),
  favorite: z.boolean().default(false),
  /**
   * The id of the group it is in, which the app shows as a vault; empty: in none. A group is sealed as an
   * item of its own, {"type":"vault","title":…}. Only the app has those: to this side it is no item.
   */
  group: text(100).default(""),
}

export const itemSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("login"),
    ...base,
    username: text(1000).default(""),
    password: text(10000).default(""),
    urls: z.array(text(2000)).max(50).default([]),
    /** An otpauth:// address or a bare base32 secret. */
    totp: text(2000).default(""),
    passkeys: z.array(passkey).max(20).default([]),
    /** "Sign in with Google": what the site was signed in with. No key or token, only the name of it. */
    signIns: z.array(signIn).max(20).default([]),
    /** Earlier passwords, newest first, so a mistaken change can be undone. */
    history: z.array(pastPassword).max(20).default([]),
  }),
  z.object({ type: z.literal("note"), ...base }),
  z.object({
    type: z.literal("card"),
    ...base,
    holder: text(500).default(""),
    number: text(100).default(""),
    expiry: text(20).default(""),
    code: text(20).default(""),
    pin: text(20).default(""),
  }),
  /** A password by itself: of a device, a file, a door. */
  z.object({
    type: z.literal("password"),
    ...base,
    password: text(10000).default(""),
    url: text(2000).default(""),
    history: z.array(pastPassword).max(20).default([]),
  }),
  /** What a program signs in with at an API. */
  z.object({
    type: z.literal("api"),
    ...base,
    /** A user name, or the id that goes with the key. */
    username: text(1000).default(""),
    key: text(10000).default(""),
    url: text(2000).default(""),
    /** YYYY-MM-DD. */
    expires: text(20).default(""),
  }),
  /** How to get into a database. */
  z.object({
    type: z.literal("database"),
    ...base,
    /** What kind it is, in the person's own words: PostgreSQL, MySQL. */
    engine: text(200).default(""),
    server: text(2000).default(""),
    port: text(20).default(""),
    database: text(1000).default(""),
    username: text(1000).default(""),
    password: text(10000).default(""),
    /** Anything else a connection needs: "sslmode=require". */
    options: text(10000).default(""),
  }),
])

export type VaultItem = z.infer<typeof itemSchema>
export type LoginItem = Extract<VaultItem, { type: "login" }>
export type Passkey = LoginItem["passkeys"][number]

const BLOCK = 256

/** The revision is part of the seal: an older copy of an item can't pass for a newer one. */
const context = (vaultId: string, itemId: string, revision: number) =>
  `item/${vaultId}/${itemId}/${revision}`

/** Trailing spaces up to the next block: hides the exact length, and JSON ignores them. */
export function padded(json: Uint8Array) {
  const out = new Uint8Array(Math.ceil((json.length + 1) / BLOCK) * BLOCK).fill(0x20)
  out.set(json)
  return out
}

export function sealItem(vaultKey: Uint8Array, vaultId: string, itemId: string, revision: number, item: VaultItem) {
  const json = utf8(JSON.stringify(itemSchema.parse(item)))
  return seal(vaultKey, padded(json), context(vaultId, itemId, revision))
}

export function openItem(vaultKey: Uint8Array, vaultId: string, itemId: string, revision: number, sealed: string) {
  const json = fromUtf8(open(vaultKey, sealed, context(vaultId, itemId, revision)))
  return itemSchema.parse(JSON.parse(json))
}
