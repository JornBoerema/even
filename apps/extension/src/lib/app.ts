import "./zod"
import {
  linkKey,
  newLinkExchange,
  openAnswer,
  readLinkAnswer,
  sealAsk,
  type LinkAnswer,
  type LinkAsk,
  type LinkRequest,
  type LinkState,
} from "@even/vault-core/browser"
import { fromBase64, toBase64, wipe } from "@even/vault-core/bytes"
import type { z } from "zod"

/**
 * The way to the Even inloggen app on this computer: the only thing the extension
 * talks to. It has no sign-in and no lock of its own and never calls the API; the
 * app's open vault is what it shows (packages/vault-core/src/browser.ts).
 *
 * Each question starts the app's helper through the browser, which hands it this
 * extension's address; the helper passes it to the running app and the answer back.
 */

/** The name the app registers its helper under (apps/vault-desktop/src/browser.rs). */
const APP = "nl.jornboerema.inloggen"
/** The app answers within seconds or not at all; nothing here waits on it for longer. */
const WAIT = 15_000

/** What the app said about its vault; `missing` and `unreachable` when it said nothing. */
export type Told = Omit<LinkAnswer, "state"> & { state: LinkState }

const silent = (state: LinkState): Told => ({ v: 2, state })

async function send(request: LinkRequest): Promise<Told> {
  try {
    const answer = await Promise.race([chrome.runtime.sendNativeMessage(APP, request), new Promise((resolve) => setTimeout(resolve, WAIT))])
    return readLinkAnswer(answer) ?? silent("unreachable")
  } catch (error) {
    // The browser knows no such helper (the app was never opened on this computer), or won't start it for this extension.
    const message = error instanceof Error ? error.message : String(error)
    return silent(/not found|forbidden/i.test(message) ? "missing" : "unreachable")
  }
}

/** How the app's vault is. `used`: you are using it here, so it should not lock by itself. */
export const status = (used = false) => send({ v: 2, type: "status", ...(used ? { used } : {}) })
/** Brings the app to the front, and starts it when it isn't running. */
export const show = () => send({ v: 2, type: "show" })
/** Locks the app's vault. */
export const lock = () => send({ v: 2, type: "lock" })

/** The conversation with the app: its public key names it, the key seals what is said. Memory only. */
type Talk = { id: string; key: string }

const readTalk = async () => ((await chrome.storage.session.get("talk")) as { talk?: Talk }).talk ?? null

async function hello(): Promise<Talk | Told> {
  const exchange = newLinkExchange()
  try {
    const told = await send({ v: 2, type: "hello", publicKey: exchange.publicKey })
    if (!told.publicKey) return told.state === "open" ? silent("unreachable") : told
    const key = linkKey(exchange.secret, told.publicKey)
    const talk = { id: told.publicKey, key: toBase64(key) }
    wipe(key)
    await chrome.storage.session.set({ talk })
    return talk
  } catch {
    return silent("unreachable")
  } finally {
    wipe(exchange.secret)
  }
}

/**
 * Asks the open vault something, sealed. `body` is null when the vault isn't open,
 * or the app didn't answer what was asked; `told` says how the vault is.
 */
export async function ask<T>(question: LinkAsk, schema: z.ZodType<T>): Promise<{ told: Told; body: T | null }> {
  let talk = (await readTalk()) ?? (await hello())
  for (let attempt = 0; ; attempt++) {
    if ("state" in talk) return { told: talk, body: null }
    const key = fromBase64(talk.key)
    try {
      const told = await send({ v: 2, type: "ask", talk: talk.id, box: sealAsk(key, question) })
      // The app was started again since: it no longer knows this conversation.
      if (told.again && attempt === 0) {
        talk = await hello()
        continue
      }
      if (told.state !== "open" || !told.box) return { told: told.again ? silent("unreachable") : told, body: null }
      return { told, body: openAnswer(key, told.box, schema) }
    } catch {
      return { told: silent("unreachable"), body: null }
    } finally {
      wipe(key)
    }
  }
}
