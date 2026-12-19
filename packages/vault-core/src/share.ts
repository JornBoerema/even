import { fromUtf8, randomBytes, toBase64, utf8 } from "./bytes"
import { itemSchema, padded, type VaultItem } from "./items"
import { branch } from "./keys"
import { KEY_LENGTH, open, seal } from "./seal"

/**
 * A login shared by a link: https://…/share/<id>#<secret>. What is shared is a copy,
 * sealed under a key made from the secret. The secret is the part after the #, which a
 * browser never sends along: the API keeps the sealed copy and can't open it.
 *
 *   secret (random) ──HKDF──▶ key       (opens the copy)
 *                         └─▶ auth key  (proves to the API that someone has the whole link)
 *
 * The id alone, as it ends up in a log, opens nothing and uses nothing up.
 *
 * Whoever has the whole link can read the copy. That is the point of it, and its risk:
 * a link stops after a while, and by default after it was opened once.
 *
 * The app (apps/vault-desktop/core/src/share.rs) makes these links; the page at /share opens them.
 */

export type ShareKeys = { key: Uint8Array; authKey: Uint8Array }

export const newShareSecret = () => randomBytes(KEY_LENGTH)

export const deriveFromShare = (secret: Uint8Array): ShareKeys => ({
  key: branch(secret, "share-key"),
  authKey: branch(secret, "share-auth"),
})

/** The secret as a link has it: base64 without its padding, safe in a web address. */
export const formatShareSecret = (secret: Uint8Array) =>
  toBase64(secret).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")

/** The secret out of a link; null when it isn't one, as when the end of the link went missing. */
export function parseShareSecret(text: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(text)) return null
  const binary = atob(`${text.replaceAll("-", "+").replaceAll("_", "/")}=`)
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

const context = (id: string) => `share/${id}`

export const sealShare = (key: Uint8Array, id: string, item: VaultItem) =>
  seal(key, padded(utf8(JSON.stringify(itemSchema.parse(item)))), context(id))

export const openShare = (key: Uint8Array, id: string, sealed: string): VaultItem =>
  itemSchema.parse(JSON.parse(fromUtf8(open(key, sealed, context(id)))))
