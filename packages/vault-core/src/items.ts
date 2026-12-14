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
})

const base = {
  title: text(500),
  notes: text(100000).default(""),
  fields: z.array(field).max(100).default([]),
  favorite: z.boolean().default(false),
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
    /** Earlier passwords, newest first, so a mistaken change can be undone. */
    history: z.array(z.object({ password: text(10000), until: z.string() })).max(20).default([]),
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
])

export type VaultItem = z.infer<typeof itemSchema>
export type LoginItem = Extract<VaultItem, { type: "login" }>

const BLOCK = 256

/** The revision is part of the seal: an older copy of an item can't pass for a newer one. */
const context = (vaultId: string, itemId: string, revision: number) =>
  `item/${vaultId}/${itemId}/${revision}`

export function sealItem(vaultKey: Uint8Array, vaultId: string, itemId: string, revision: number, item: VaultItem) {
  const json = utf8(JSON.stringify(itemSchema.parse(item)))
  // Trailing spaces up to the next block: hides the exact length, and JSON ignores them.
  const padded = new Uint8Array(Math.ceil((json.length + 1) / BLOCK) * BLOCK).fill(0x20)
  padded.set(json)
  return seal(vaultKey, padded, context(vaultId, itemId, revision))
}

export function openItem(vaultKey: Uint8Array, vaultId: string, itemId: string, revision: number, sealed: string) {
  const json = fromUtf8(open(vaultKey, sealed, context(vaultId, itemId, revision)))
  return itemSchema.parse(JSON.parse(json))
}
