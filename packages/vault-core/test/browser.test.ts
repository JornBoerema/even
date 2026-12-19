// Only this test reads and writes files; the package itself stays free of Node.
/// <reference types="node" />
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import {
  answerLinkExchange,
  itemsAnswerSchema,
  linkKey,
  newLinkExchange,
  openAnswer,
  openAsk,
  readLinkAnswer,
  saveAnswerSchema,
  sealAnswer,
  sealAsk,
  type LinkAsk,
} from "../src/browser"
import { fromBase64, toBase64 } from "../src/bytes"
import type { VaultItem } from "../src/items"

/**
 * What the browser extension and the Even inloggen app say to each other. The app
 * is Rust (apps/vault-desktop/core/src/browser.rs); both must arrive at the same
 * key and read each other's questions and answers. `fixtures/browser-web.json` is
 * a conversation this side made, which the Rust tests open; `browser-rust.json`
 * is one the Rust side made. Make them anew with
 *   VAULT_FIXTURE=write pnpm --filter @even/vault-core test
 *   cargo test -p even-vault-core --test web -- --ignored
 */
const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../../../apps/vault-desktop/core/tests/fixtures")

const LOGIN: VaultItem = {
  type: "login",
  title: "GitHub 👍",
  username: "sam@example.nl",
  password: 's3cret-påsswörd "quoted" \\ end',
  urls: ["https://github.com/login"],
  totp: "",
  passkeys: [],
  signIns: [],
  notes: "Line one\nLine two",
  fields: [{ label: "Herstelcode", value: "1234-5678", hidden: true }],
  favorite: true,
  group: "",
  history: [{ password: "the one before", until: "2026-12-01T10:00:00.000Z" }],
}

type Fixture = {
  askerSecret: string
  askerPublicKey: string
  appPublicKey: string
  key: string
  ask: { text: string; box: string; item?: VaultItem }
  answer: { text: string; box: string; items?: VaultItem[] }
}

describe("the extension and the app", () => {
  it("arrive at the same key, and read each other", () => {
    const mine = newLinkExchange()
    const app = answerLinkExchange(mine.publicKey)
    const key = linkKey(mine.secret, app.publicKey)
    expect(key).toEqual(app.key)
    const ask: LinkAsk = { type: "save", id: null, item: LOGIN }
    expect(openAsk(app.key, sealAsk(key, ask))).toEqual(ask)
    const entry = { id: "a", vaultId: "v", revision: 2, updatedAt: "2026-12-19T10:00:00.000Z", item: LOGIN }
    expect(openAnswer(key, sealAnswer(app.key, { entry }), saveAnswerSchema)).toEqual({ entry })
    expect(openAnswer(key, sealAnswer(app.key, { error: "conflict" }), saveAnswerSchema)).toEqual({ error: "conflict" })
  })

  it("does not take a question for an answer, nor another conversation's", () => {
    const mine = newLinkExchange()
    const app = answerLinkExchange(mine.publicKey)
    const other = answerLinkExchange(mine.publicKey)
    const key = linkKey(mine.secret, app.publicKey)
    const ask = sealAsk(key, { type: "items", after: 0, fresh: false })
    expect(() => openAnswer(key, ask, itemsAnswerSchema)).toThrow()
    expect(() => openAsk(other.key, ask)).toThrow()
    expect(() => linkKey(mine.secret, "not a key")).toThrow()
  })

  it("shows an item of a shape it doesn't know as one that can't be opened", () => {
    const mine = newLinkExchange()
    const app = answerLinkExchange(mine.publicKey)
    const key = linkKey(mine.secret, app.publicKey)
    const entries = [{ id: "a", vaultId: "v", revision: 1, updatedAt: "", item: { type: "passkey", title: "Later" } }]
    expect(openAnswer(key, sealAnswer(app.key, { entries, next: null }), itemsAnswerSchema).entries[0]!.item).toBeNull()
  })

  it("only takes an answer of this version", () => {
    expect(readLinkAnswer({ v: 2, state: "locked", user: { id: "u", email: "sam@example.nl" } })?.state).toBe("locked")
    expect(readLinkAnswer({ v: 1, state: "open" })).toBeNull()
    expect(readLinkAnswer({ open: true })).toBeNull()
    expect(readLinkAnswer(undefined)).toBeNull()
  })

  it.runIf(process.env.VAULT_FIXTURE === "write")("writes a conversation for the Rust tests to open", () => {
    const mine = newLinkExchange()
    const app = answerLinkExchange(mine.publicKey)
    const key = linkKey(mine.secret, app.publicKey)
    const ask: LinkAsk = { type: "save", id: "0b0a5d2e-6c57-4a41-8f3b-0c4d5e6f7a81", item: LOGIN }
    const answer = { entries: [], next: null }
    const fixture: Fixture = {
      askerSecret: toBase64(mine.secret),
      askerPublicKey: mine.publicKey,
      appPublicKey: app.publicKey,
      key: toBase64(key),
      ask: { text: JSON.stringify(ask), box: sealAsk(key, ask), item: LOGIN },
      answer: { text: JSON.stringify(answer), box: sealAnswer(app.key, answer) },
    }
    mkdirSync(fixtures, { recursive: true })
    writeFileSync(join(fixtures, "browser-web.json"), `${JSON.stringify(fixture, null, 2)}\n`)
  })

  it.runIf(existsSync(join(fixtures, "browser-rust.json")))("reads a conversation the Rust app made", () => {
    const made = JSON.parse(readFileSync(join(fixtures, "browser-rust.json"), "utf8")) as Fixture
    const key = linkKey(fromBase64(made.askerSecret), made.appPublicKey)
    expect(toBase64(key)).toBe(made.key)
    expect(openAsk(key, made.ask.box)).toEqual(JSON.parse(made.ask.text))
    const page = openAnswer(key, made.answer.box, itemsAnswerSchema)
    expect(page.next).toBe(4)
    // Every item the app opened arrives whole; the one it could not open is null.
    expect(page.entries.map((entry) => entry.item)).toEqual([...made.answer.items!, null])
    expect(page.entries[0]).toMatchObject({ id: "0b0a5d2e-6c57-4a41-8f3b-0c4d5e6f7a81", vaultId: "7f0f6c1e-2f0b-4c56-9d0a-3f0e5b7a9c11", revision: 1 })
  })
})
