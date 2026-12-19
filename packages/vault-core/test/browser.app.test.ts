// Only this test starts a program; the package itself stays free of Node.
/// <reference types="node" />
import { spawn } from "node:child_process"
import { describe, expect, it } from "vitest"
import { p256 } from "@noble/curves/nist.js"
import { sha256 } from "@noble/hashes/sha2.js"
import {
  itemsAnswerSchema,
  linkKey,
  newLinkExchange,
  openAnswer,
  passkeyCreateAnswerSchema,
  passkeyGetAnswerSchema,
  readLinkAnswer,
  saveAnswerSchema,
  sealAsk,
  type LinkAnswer,
  type LinkAsk,
  type LinkRequest,
} from "../src/browser"
import type { VaultItem } from "../src/items"

/**
 * The whole way from the extension to the Even inloggen app, with the real app:
 * what a browser does is done here (start the app's executable as helper with the
 * extension's address, a question in, an answer out), against the demo vault.
 *
 * It needs the app, so it only runs when told where that is:
 *   apps/vault-desktop/scripts/link-check.sh
 * which starts the demo app on a socket of its own and then this test.
 */
const APP = process.env.EVEN_INLOGGEN
const OURS = "chrome-extension://beadehgmibbaoajfcjgdppgomdojdlki/"

/** As a browser hands a question to a helper: a length, then JSON; the answer comes back the same way. */
function native(request: unknown, origin = OURS): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const helper = spawn(APP!, [origin], { stdio: ["pipe", "pipe", "ignore"] })
    const chunks: Buffer[] = []
    helper.stdout.on("data", (chunk: Buffer) => chunks.push(chunk))
    helper.on("error", reject)
    helper.on("close", () => {
      const out = Buffer.concat(chunks)
      if (out.length < 4) return reject(new Error("the helper said nothing"))
      resolve(JSON.parse(out.subarray(4, 4 + out.readUInt32LE(0)).toString("utf8")))
    })
    const body = Buffer.from(JSON.stringify(request), "utf8")
    const length = Buffer.alloc(4)
    length.writeUInt32LE(body.length)
    helper.stdin.end(Buffer.concat([length, body]))
  })
}

const send = async (request: LinkRequest | Record<string, unknown>, origin?: string): Promise<LinkAnswer> => {
  const answer = readLinkAnswer(await native(request, origin))
  if (!answer) throw new Error("not an answer")
  return answer
}

const LOGIN: VaultItem = {
  type: "login",
  title: "Example",
  username: "sam@example.nl",
  password: "not a real password",
  urls: ["example.com"],
  totp: "",
  passkeys: [],
  signIns: [],
  notes: "",
  fields: [],
  favorite: false,
  group: "",
  history: [],
}

describe.skipIf(!APP)("the extension and the running app", () => {
  it("gets the open vault's items, sealed, and nothing without a conversation", async () => {
    const before = await send({ v: 2, type: "status" })
    expect(before.state).toBe("open")
    expect(before.user?.email).toBe("demo@example.com")
    expect(before.stamp).toMatch(/^[0-9a-f]{16}$/)
    // Nothing of the vault goes out in the open.
    expect(before.box).toBeUndefined()

    const mine = newLinkExchange()
    const hello = await send({ v: 2, type: "hello", publicKey: mine.publicKey })
    expect(hello.state).toBe("open")
    expect(hello.publicKey).toBeTruthy()
    const key = linkKey(mine.secret, hello.publicKey!)

    const ids = new Set<string>()
    let after = 0
    for (;;) {
      const told = await send({ v: 2, type: "ask", talk: hello.publicKey!, box: sealAsk(key, { type: "items", after, fresh: after === 0 }) })
      expect(told.state).toBe("open")
      expect(told.stamp).toBe(before.stamp)
      const page = openAnswer(key, told.box!, itemsAnswerSchema)
      for (const entry of page.entries) {
        expect(entry.item).not.toBeNull()
        ids.add(entry.id)
      }
      if (page.next === null) break
      expect(page.next).toBeGreaterThan(after)
      after = page.next
    }
    expect(ids.size).toBeGreaterThan(0)

    // A conversation the app doesn't know: begin again, and no items.
    const other = newLinkExchange()
    const strange = await send({ v: 2, type: "ask", talk: other.publicKey, box: sealAsk(key, { type: "items", after: 0, fresh: false }) })
    expect(strange.again).toBe(true)
    expect(strange.box).toBeUndefined()
    // The right conversation with the wrong key: the same.
    const forged = await send({ v: 2, type: "ask", talk: hello.publicKey!, box: sealAsk(linkKey(other.secret, hello.publicKey!), { type: "items", after: 0, fresh: false }) })
    expect(forged.again).toBe(true)
    expect(forged.box).toBeUndefined()

    // The demo vault has no API behind it: saving fails, and says so sealed.
    const saved = await send({ v: 2, type: "ask", talk: hello.publicKey!, box: sealAsk(key, { type: "save", id: null, item: LOGIN }) })
    expect(saved.state).toBe("open")
    expect(openAnswer(key, saved.box!, saveAnswerSchema)).toEqual({ error: "failed" })
  })

  it("signs in with a passkey itself, and only for its own site", async () => {
    const mine = newLinkExchange()
    const hello = await send({ v: 2, type: "hello", publicKey: mine.publicKey })
    const key = linkKey(mine.secret, hello.publicKey!)
    const ask = async (question: LinkAsk) => (await send({ v: 2, type: "ask", talk: hello.publicKey!, box: sealAsk(key, question) })).box!

    const { entries } = openAnswer(key, await ask({ type: "items", after: 0, fresh: false }), itemsAnswerSchema)
    const login = entries.find((entry) => entry.item?.type === "login" && entry.item.passkeys.length > 0)!
    const passkey = login.item?.type === "login" ? login.item.passkeys[0]! : null
    expect(passkey?.rpId).toBe("github.com")
    // The key itself stays in the app.
    expect(passkey?.privateKey).toBe("")

    const question = { type: "passkey-get", item: login.id, credentialId: passkey!.credentialId, origin: "https://github.com", rpId: "github.com", challenge: "Y2hhbGxlbmdl" } as const
    const answer = openAnswer(key, await ask(question), passkeyGetAnswerSchema)
    if ("error" in answer) throw new Error(answer.error)
    const bytes = (text: string) => new Uint8Array(Buffer.from(text, "base64url"))
    const client = bytes(answer.passkey.clientDataJSON)
    expect(JSON.parse(new TextDecoder().decode(client))).toEqual({ type: "webauthn.get", challenge: "Y2hhbGxlbmdl", origin: "https://github.com", crossOrigin: false })
    // The demo vault's passkey has a made-up key: 32 times 7.
    const signed = new Uint8Array([...bytes(answer.passkey.authenticatorData), ...sha256(client)])
    expect(p256.verify(bytes(answer.passkey.signature), signed, p256.getPublicKey(new Uint8Array(32).fill(7)), { format: "der", lowS: false })).toBe(true)

    expect(openAnswer(key, await ask({ ...question, origin: "https://github.com.evil.net" }), passkeyGetAnswerSchema)).toEqual({ error: "other-site" })
    expect(openAnswer(key, await ask({ ...question, credentialId: "YW5vdGhlcg" }), passkeyGetAnswerSchema)).toEqual({ error: "failed" })
    // Nothing can be saved in the demo vault, so the site gets no passkey either.
    const create = { type: "passkey-create", item: null, origin: "https://example.com", rpId: "example.com", rpName: "Example", userId: "dXNlci0x", userName: "sam@example.nl", userDisplayName: "Sam", challenge: "Y2hhbGxlbmdl" } as const
    expect(openAnswer(key, await ask(create), passkeyCreateAnswerSchema)).toEqual({ error: "failed" })
  })

  it("answers no one else, and no other version", async () => {
    expect((await send({ v: 2, type: "status" }, "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/")).state).toBe("unreachable")
    expect((await send({ v: 1, type: "status" })).state).toBe("unreachable")
    expect((await send({ v: 2, type: "nothing" })).state).toBe("unreachable")
  })

  it("locks along with the app", async () => {
    const mine = newLinkExchange()
    const hello = await send({ v: 2, type: "hello", publicKey: mine.publicKey })
    const key = linkKey(mine.secret, hello.publicKey!)
    expect((await send({ v: 2, type: "lock" })).state).toBe("locked")
    const told = await send({ v: 2, type: "ask", talk: hello.publicKey!, box: sealAsk(key, { type: "items", after: 0, fresh: false }) })
    expect(told.state).not.toBe("open")
    expect(told.box).toBeUndefined()
    expect((await send({ v: 2, type: "status" })).state).not.toBe("open")
  })
})
