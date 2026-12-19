// Only this test reads and writes files; the package itself stays free of Node.
/// <reference types="node" />
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { x25519 } from "@noble/curves/ed25519.js"
import { describe, expect, it } from "vitest"
import { fromBase64, toBase64 } from "../src/bytes"
import { itemSchema, openItem, sealItem, type VaultItem } from "../src/items"
import {
  changePassword,
  createAccount,
  createVaultKey,
  deriveFromPassword,
  deriveFromRecovery,
  openAccountKey,
  openAccountKeyByRecovery,
  openSecretKey,
  openVaultKey,
  readRecoveryKey,
  readSecretKey,
} from "../src/keys"
import { parseRecoveryKey } from "../src/recovery"
import { open } from "../src/seal"
import { formatSecretKey, newSecretKey, parseSecretKey } from "../src/secret"
import { deriveFromShare, formatShareSecret, newShareSecret, openShare, parseShareSecret, sealShare } from "../src/share"
import {
  changePasswordSchema,
  createShareSchema,
  passwordLockSchema,
  renewRecoverySchema,
  saveItemSchema,
  setupSchema,
  signInSchema,
  signInStartSchema,
  unlockSchema,
} from "../src/wire"

/**
 * Even inloggen's desktop app (apps/vault-desktop) does this package's work again in
 * Rust. Both must stay the same, byte for byte: a vault made by one opens in the other.
 *
 * `fixtures/rust.json` is a vault the Rust side made; this opens it. `fixtures/web.json`
 * is one this side made, which the Rust tests open (core/tests/web.rs).
 * `fixtures/requests.json` is every change the Rust app asked of the API through a
 * vault's whole life; the API's own validators judge them here. Make them anew with
 *   VAULT_FIXTURE=write pnpm --filter @even/vault-core test
 *   cargo test -p even-vault-core --test web -- --ignored
 *   VAULT_FIXTURE=write cargo test          (in apps/vault-desktop)
 */
const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../../../apps/vault-desktop/core/tests/fixtures")

type Fixture = {
  userId: string
  password: string
  passwordLock: Awaited<ReturnType<typeof createAccount>>["password"]
  /** The same vault under its own lock: the master password and the secret key together. */
  ownLock: { secretKey: string; passwordLock: Awaited<ReturnType<typeof createAccount>>["password"] }
  recoveryLock: Awaited<ReturnType<typeof createAccount>>["recovery"]
  publicKey: string
  wrappedPrivateKey: string
  recoveryKey: string
  accountKey: string
  vaultId: string
  wrappedVaultKey: string
  vaultKey: string
  items: { id: string; revision: number; sealed: string; item: VaultItem }[]
  /** The first item, shared by a link. */
  share: { link: string; authKey: string; sealed: string }
}

const ITEMS: VaultItem[] = [
  {
    type: "login",
    title: "GitHub 👍",
    username: "sam@example.nl",
    password: "s3cret-påsswörd \"quoted\" \\ end",
    urls: ["https://github.com/login", "github.com"],
    totp: "otpauth://totp/GitHub:sam?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=GitHub",
    passkeys: [
      {
        credentialId: "AAECAwQFBgcICQoLDA0ODw",
        rpId: "github.com",
        userHandle: "dXNlci0x",
        userName: "sam@example.nl",
        userDisplayName: "Sam",
        // 32 times 7: no one's key.
        privateKey: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc",
        createdAt: "2026-12-19T10:00:00.000Z",
      },
    ],
    signIns: [{ provider: "google", account: "sam@example.nl" }],
    notes: "Line one\nLine two",
    fields: [{ label: "Herstelcode", value: "1234-5678", hidden: true }],
    favorite: true,
    group: "3e3d8051-9f8a-4d74-bc6e-3f7a8b9cadb4",
    history: [{ password: "the one before", until: "2026-12-01T10:00:00.000Z" }],
  },
  { type: "note", title: "Wifi thuis", notes: "x".repeat(700), fields: [], favorite: false, group: "" },
  { type: "card", title: "Bankpas", holder: "S. de Vries", number: "4111 1111 1111 1111", expiry: "12/29", code: "123", pin: "0000", notes: "", fields: [], favorite: false, group: "" },
  {
    type: "password",
    title: "Router",
    password: "not a real one",
    url: "http://192.168.1.1",
    history: [{ password: "the one before", until: "2026-12-01T10:00:00.000Z" }],
    notes: "", fields: [], favorite: false, group: "",
  },
  { type: "api", title: "Example API", username: "client-1", key: "not-a-real-key", url: "https://api.example.nl", expires: "2027-06-30", notes: "", fields: [], favorite: false, group: "" },
  {
    type: "database",
    title: "Webshop",
    engine: "PostgreSQL",
    server: "db.example.nl",
    port: "5432",
    database: "shop",
    username: "sam",
    password: "not a real one",
    options: "sslmode=require",
    notes: "", fields: [], favorite: false, group: "",
  },
]

describe("the Rust app and the web keep one format", () => {
  it.runIf(process.env.VAULT_FIXTURE === "write")("writes a vault for the Rust tests to open", async () => {
    const userId = "wXb3kQ9mZr2LpT7vN5cY8dJf"
    // "é" and a ligature: the master password is normalised (NFKC) before the derivation.
    const password = "correct horse café ﬁn 🔑"
    const account = await createAccount(userId, password)
    const secretKey = newSecretKey()
    const ownLock = await changePassword(userId, password, account.accountKey, secretKey)
    const vaultId = crypto.randomUUID()
    const vault = createVaultKey(userId, vaultId, account.accountKey)
    const shareId = crypto.randomUUID()
    const shareSecret = newShareSecret()
    const share = deriveFromShare(shareSecret)
    const fixture: Fixture = {
      userId,
      password,
      passwordLock: account.password,
      ownLock: { secretKey: formatSecretKey(secretKey), passwordLock: ownLock },
      recoveryLock: account.recovery,
      publicKey: account.publicKey,
      wrappedPrivateKey: account.wrappedPrivateKey,
      recoveryKey: account.recoveryKey,
      accountKey: toBase64(account.accountKey),
      vaultId,
      wrappedVaultKey: vault.wrappedKey,
      vaultKey: toBase64(vault.vaultKey),
      items: ITEMS.map((item, index) => {
        const id = crypto.randomUUID()
        const revision = index + 1
        return { id, revision, sealed: sealItem(vault.vaultKey, vaultId, id, revision, item), item: itemSchema.parse(item) }
      }),
      share: {
        link: `https://example.nl/share/${shareId}#${formatShareSecret(shareSecret)}`,
        authKey: toBase64(share.authKey),
        sealed: sealShare(share.key, shareId, ITEMS[0]),
      },
    }
    mkdirSync(fixtures, { recursive: true })
    writeFileSync(join(fixtures, "web.json"), `${JSON.stringify(fixture, null, 2)}\n`)
  })

  it.runIf(existsSync(join(fixtures, "rust.json")))("opens a vault the Rust app made", async () => {
    const made = JSON.parse(readFileSync(join(fixtures, "rust.json"), "utf8")) as Fixture
    const accountKey = fromBase64(made.accountKey)

    const byPassword = await deriveFromPassword(made.password, made.passwordLock.kdf)
    expect(toBase64(byPassword.authKey)).toBe(made.passwordLock.authKey)
    expect(openAccountKey(made.userId, byPassword.wrapKey, made.passwordLock.wrappedAccountKey)).toEqual(accountKey)

    const own = made.ownLock.passwordLock
    expect(own.kdf.v).toBe(2)
    expect(passwordLockSchema.safeParse(own).success).toBe(true)
    const secretKey = parseSecretKey(made.ownLock.secretKey)!
    const byBoth = await deriveFromPassword(made.password, own.kdf, secretKey)
    expect(toBase64(byBoth.authKey)).toBe(own.authKey)
    expect(openAccountKey(made.userId, byBoth.wrapKey, own.wrappedAccountKey)).toEqual(accountKey)
    expect(openSecretKey(made.userId, accountKey, own.wrappedSecretKey!)).toEqual(secretKey)
    expect(readSecretKey(made.userId, accountKey, own.wrappedSecretKey!)).toBe(made.ownLock.secretKey)
    // Without the secret key the password alone derives nothing for this lock.
    await expect(deriveFromPassword(made.password, own.kdf)).rejects.toThrow()

    const secret = parseRecoveryKey(made.recoveryKey)!
    const byRecovery = deriveFromRecovery(secret)
    expect(toBase64(byRecovery.authKey)).toBe(made.recoveryLock.authKey)
    expect(openAccountKeyByRecovery(made.userId, byRecovery.wrapKey, made.recoveryLock.wrappedAccountKey)).toEqual(accountKey)
    expect(readRecoveryKey(made.userId, accountKey, made.recoveryLock.wrappedRecoveryKey)).toBe(made.recoveryKey)

    const privateKey = open(accountKey, made.wrappedPrivateKey, `private-key/${made.userId}`)
    expect(toBase64(x25519.getPublicKey(privateKey))).toBe(made.publicKey)

    const vaultKey = openVaultKey(made.userId, made.vaultId, accountKey, made.wrappedVaultKey)
    expect(toBase64(vaultKey)).toBe(made.vaultKey)
    expect(made.items.length).toBeGreaterThan(0)
    for (const { id, revision, sealed, item } of made.items)
      expect(openItem(vaultKey, made.vaultId, id, revision, sealed)).toEqual(item)

    const link = new URL(made.share.link)
    const share = deriveFromShare(parseShareSecret(link.hash.slice(1))!)
    expect(toBase64(share.authKey)).toBe(made.share.authKey)
    const shareId = link.pathname.split("/").at(-1)!
    expect(openShare(share.key, shareId, made.share.sealed)).toEqual(made.items[0].item)
    expect(() => openShare(share.key, crypto.randomUUID(), made.share.sealed)).toThrow()
    expect(parseShareSecret(link.hash.slice(1, -1))).toBeNull()
  })

  it.runIf(existsSync(join(fixtures, "requests.json")))("accepts every request the Rust app sends", () => {
    type Sent = { method: string; path: string; body: unknown }
    const sent = JSON.parse(readFileSync(join(fixtures, "requests.json"), "utf8")) as Sent[]
    // The schema each route of apps/api/src/vault/routes.ts reads its body with.
    const routes: [string, RegExp, { safeParse: (body: unknown) => { success: boolean } }][] = [
      ["POST", /^\/api\/vault\/account$/, setupSchema],
      ["POST", /^\/api\/vault\/sign-in\/start$/, signInStartSchema],
      ["POST", /^\/api\/vault\/sign-in(\/recover)?$/, signInSchema],
      ["POST", /^\/api\/vault\/(unlock|recover)$/, unlockSchema],
      ["PUT", /^\/api\/vault\/password$/, changePasswordSchema],
      ["PUT", /^\/api\/vault\/recovery$/, renewRecoverySchema],
      ["PUT", /^\/api\/vault\/items\/[0-9a-f-]{36}$/, saveItemSchema],
      ["POST", /^\/api\/vault\/shares$/, createShareSchema],
    ]
    const judged = new Set<string>()
    for (const { method, path, body } of sent) {
      const route = routes.find(([verb, pattern]) => verb === method && pattern.test(path))
      // Locking and the bin send no body worth judging.
      if (!route) continue
      // A wrong password is still a well-formed request: every one of them passes.
      expect(route[2].safeParse(body).success, `${method} ${path}`).toBe(true)
      judged.add(`${route[0]} ${route[1].source}`)
    }
    expect(judged.size).toBe(routes.length)
  })
})
