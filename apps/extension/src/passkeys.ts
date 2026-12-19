/**
 * Runs in the page itself, before its own scripts, and stands in front of the
 * browser's passkeys (navigator.credentials). Asked for one, it passes the
 * question on to Even (content.ts). When Even has nothing for it, isn't there, or
 * you close its bar, the browser's own passkeys answer as if this weren't here.
 *
 * A page can see and change everything in this file, so nothing here is trusted:
 * it holds no secret, and decides nothing. Whose site it is comes from the browser
 * (background.ts), and the signature is made in the app, for that site alone.
 */

/** What the page asks; bytes are base64url. */
export type PasskeyAsk =
  | {
      id: string
      kind: "create"
      rpId: string
      rpName: string
      userId: string
      userName: string
      userDisplayName: string
      challenge: string
      /** Passkeys the account already has: with one of these in the vault, no second is made. */
      exclude: string[]
    }
  /** `conditional`: no one pressed anything yet; the page only says it would take a passkey. `allow` empty: any. */
  | { id: string; kind: "get"; rpId: string; challenge: string; allow: string[]; conditional: boolean }

export type PasskeyAnswer =
  /** Even's bar is up: the answer will take as long as you do. */
  | { id: string; shown: true }
  /** Leave it to the browser. */
  | { id: string; native: true }
  /** What the site should get to hear, by its name in WebAuthn. */
  | { id: string; error: "InvalidStateError" }
  | { id: string; created: { credentialId: string; clientDataJSON: string; attestationObject: string; authenticatorData: string; publicKey: string } }
  | { id: string; signed: { credentialId: string; clientDataJSON: string; authenticatorData: string; signature: string; userHandle: string } }

type Done = Exclude<PasskeyAnswer, { shown: true } | { native: true }>

;(() => {
  if (window.top !== window || !window.PublicKeyCredential || !window.CredentialsContainer) return
  const container = CredentialsContainer.prototype
  const browserCreate = container.create
  const browserGet = container.get

  /** How long the page waits for Even before the browser takes over, with no bar up. */
  const PATIENCE = 4000
  const ES256 = -7

  const toText = (source: BufferSource) => {
    const bytes = ArrayBuffer.isView(source) ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength) : new Uint8Array(source)
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
  }
  const toBuffer = (text: string) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0)).buffer

  const say = (type: string, detail: string) => document.dispatchEvent(new CustomEvent(type, { detail }))
  const refuse = (name: string, message: string) => new DOMException(message, name)

  const waiting = new Map<string, (answer: PasskeyAnswer) => void>()
  document.addEventListener("even-passkey-answer", (event) => {
    try {
      const answer = JSON.parse(String((event as CustomEvent).detail)) as PasskeyAnswer
      waiting.get(answer.id)?.(answer)
    } catch {
      // Not from Even.
    }
  })

  // Even's other half comes when the page is there (content.ts): questions from before that wait for it.
  let ready = false
  const early = new Map<string, PasskeyAsk>()
  document.addEventListener("even-passkey-ready", () => {
    ready = true
    for (const question of early.values()) say("even-passkey-ask", JSON.stringify(question))
    early.clear()
  })

  /** Asks Even. Null: the browser should do it. Rejects when the page gives up, or its time is over. */
  function even(question: PasskeyAsk, signal: AbortSignal | null | undefined, timeout: number): Promise<Done | null> {
    return new Promise((resolve, reject) => {
      const { id } = question
      const conditional = question.kind === "get" && question.conditional
      const timers: number[] = []
      const end = () => {
        waiting.delete(id)
        early.delete(id)
        timers.forEach((timer) => clearTimeout(timer))
        signal?.removeEventListener("abort", stop)
      }
      const giveUp = () => {
        end()
        say("even-passkey-cancel", id)
      }
      const stop = () => {
        giveUp()
        reject(signal!.reason)
      }
      signal?.addEventListener("abort", stop)
      if (!conditional) {
        timers.push(
          window.setTimeout(() => {
            giveUp()
            resolve(null)
          }, PATIENCE),
          window.setTimeout(() => {
            giveUp()
            reject(refuse("NotAllowedError", "The operation either timed out or was not allowed."))
          }, timeout)
        )
      }
      waiting.set(id, (answer) => {
        if ("shown" in answer) return clearTimeout(timers[0])
        end()
        resolve("native" in answer ? null : answer)
      })
      if (ready) say("even-passkey-ask", JSON.stringify(question))
      else early.set(id, question)
    })
  }

  /** As the browser bounds it: what a site asks, within reason. */
  const timeoutOf = (asked: number | undefined) => Math.min(Math.max(asked ?? 300_000, 30_000), 600_000)
  const newId = () => crypto.randomUUID()

  /** What the page asks for, or null when that is not for Even: a security key, another kind of key. */
  function readCreate(options: CredentialCreationOptions | undefined): PasskeyAsk | null {
    const asked = options?.publicKey
    if (!asked || options.signal?.aborted || (options as { mediation?: string }).mediation === "conditional") return null
    if (asked.authenticatorSelection?.authenticatorAttachment === "cross-platform") return null
    if ((asked as { hints?: string[] }).hints?.[0] === "security-key") return null
    const kinds = Array.from(asked.pubKeyCredParams)
    if (kinds.length > 0 && !kinds.some((kind) => kind.type === "public-key" && kind.alg === ES256)) return null
    return {
      id: newId(),
      kind: "create",
      rpId: asked.rp.id ?? location.hostname,
      rpName: String(asked.rp.name ?? ""),
      userId: toText(asked.user.id),
      userName: String(asked.user.name ?? ""),
      userDisplayName: String(asked.user.displayName ?? ""),
      challenge: toText(asked.challenge),
      exclude: Array.from(asked.excludeCredentials ?? [], ({ id }) => toText(id)),
    }
  }

  function readGet(options: CredentialRequestOptions | undefined): PasskeyAsk | null {
    const asked = options?.publicKey
    if (!asked || options.signal?.aborted || options.mediation === "silent") return null
    if ((asked as { hints?: string[] }).hints?.[0] === "security-key") return null
    return {
      id: newId(),
      kind: "get",
      rpId: asked.rpId ?? location.hostname,
      challenge: toText(asked.challenge),
      allow: Array.from(asked.allowCredentials ?? [], ({ id }) => toText(id)),
      conditional: options.mediation === "conditional",
    }
  }

  const attempt = <T>(read: () => T | null) => {
    try {
      return read()
    } catch {
      // Not what WebAuthn expects: the browser says so better.
      return null
    }
  }

  /** An object of the browser's own class, with values of its own in front of the class's. */
  function dressed<T extends object>(prototype: T, values: Record<string, unknown>) {
    const made = Object.create(prototype) as T
    for (const [name, value] of Object.entries(values)) Object.defineProperty(made, name, { value, enumerable: typeof value !== "function", configurable: true })
    return made
  }

  function credential(credentialId: string, response: AuthenticatorResponse, results: object, responseJson: object) {
    return dressed(PublicKeyCredential.prototype, {
      id: credentialId,
      rawId: toBuffer(credentialId),
      type: "public-key",
      authenticatorAttachment: "platform",
      response,
      getClientExtensionResults: () => results,
      toJSON: () => ({ id: credentialId, rawId: credentialId, type: "public-key", authenticatorAttachment: "platform", clientExtensionResults: results, response: responseJson }),
    })
  }

  function result(answer: Done, extensions: AuthenticationExtensionsClientInputs | undefined) {
    if ("error" in answer) throw refuse(answer.error, "The user already has a passkey for this site.")
    if ("created" in answer) {
      const { credentialId, clientDataJSON, attestationObject, authenticatorData, publicKey } = answer.created
      const transports = ["internal"]
      const results = {
        ...(extensions?.credProps ? { credProps: { rk: true } } : {}),
        ...(extensions?.prf ? { prf: { enabled: false } } : {}),
      }
      const response = dressed(AuthenticatorAttestationResponse.prototype, {
        clientDataJSON: toBuffer(clientDataJSON),
        attestationObject: toBuffer(attestationObject),
        getAuthenticatorData: () => toBuffer(authenticatorData),
        getPublicKey: () => toBuffer(publicKey),
        getPublicKeyAlgorithm: () => ES256,
        getTransports: () => [...transports],
      })
      return credential(credentialId, response, results, { clientDataJSON, attestationObject, authenticatorData, publicKey, publicKeyAlgorithm: ES256, transports })
    }
    const { credentialId, clientDataJSON, authenticatorData, signature, userHandle } = answer.signed
    const response = dressed(AuthenticatorAssertionResponse.prototype, {
      clientDataJSON: toBuffer(clientDataJSON),
      authenticatorData: toBuffer(authenticatorData),
      signature: toBuffer(signature),
      userHandle: toBuffer(userHandle),
    })
    return credential(credentialId, response, {}, { clientDataJSON, authenticatorData, signature, userHandle })
  }

  /** The page would take a passkey, while you may just type: the browser offers its own meanwhile, and whichever you pick first wins. */
  function beside(self: CredentialsContainer, question: PasskeyAsk, options: CredentialRequestOptions) {
    const stop = new AbortController()
    const { signal } = options
    signal?.addEventListener("abort", () => stop.abort(signal.reason), { once: true })
    return new Promise<Credential | null>((resolve, reject) => {
      even(question, stop.signal, 0).then(
        (answer) => {
          if (!answer || "error" in answer) return
          resolve(result(answer, undefined))
          stop.abort()
        },
        () => {}
      )
      browserGet.call(self, { ...options, signal: stop.signal }).then(
        (chosen) => {
          resolve(chosen)
          stop.abort()
        },
        (error: unknown) => {
          reject(error)
          stop.abort()
        }
      )
    })
  }

  const replace = (name: "create" | "get", value: unknown) => Object.defineProperty(container, name, { value, writable: true, enumerable: true, configurable: true })

  replace("create", async function create(this: CredentialsContainer, options?: CredentialCreationOptions) {
    const question = attempt(() => readCreate(options))
    const answer = question && (await even(question, options!.signal, timeoutOf(options!.publicKey!.timeout)))
    return answer ? result(answer, options!.publicKey!.extensions) : browserCreate.call(this, options)
  })

  replace("get", async function get(this: CredentialsContainer, options?: CredentialRequestOptions) {
    const question = attempt(() => readGet(options))
    if (question?.kind === "get" && question.conditional) return beside(this, question, options!)
    const answer = question && (await even(question, options!.signal, timeoutOf(options!.publicKey!.timeout)))
    return answer ? result(answer, undefined) : browserGet.call(this, options)
  })
})()
