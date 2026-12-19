// Only this test starts a program; the package itself stays free of Node.
/// <reference types="node" />
import { spawn } from "node:child_process"
import { describe, expect, it } from "vitest"
import { itemsAnswerSchema, linkKey, newLinkExchange, openAnswer, readLinkAnswer, saveAnswerSchema, sealAsk, type LinkAnswer, type LinkRequest } from "../src/browser"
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
  notes: "",
  fields: [],
  favorite: false,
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
