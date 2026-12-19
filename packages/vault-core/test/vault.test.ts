import { describe, expect, it } from "vitest"
import { fromBase64, randomBytes, toBase64, utf8 } from "../src/bytes"
import { generatePassword, generatorBits, GENERATOR_DEFAULTS, randomBelow } from "../src/generator"
import { fieldText, openItem, sealItem, type VaultItem } from "../src/items"
import {
  changePassword,
  createAccount,
  createVaultKey,
  deriveFromPassword,
  deriveFromRecovery,
  openAccountKey,
  openAccountKeyByRecovery,
  openVaultKey,
  readRecoveryKey,
  renewRecoveryKey,
  validKdf,
} from "../src/keys"
import { formatRecoveryKey, newRecoverySecret, parseRecoveryKey } from "../src/recovery"
import { open, seal, SealError } from "../src/seal"
import { parseTotp, totpAbout, totpCode } from "../src/totp"
import { generatePassphrase, passphraseBits } from "../src/passphrase"
import { WORDS } from "../src/wordlist"
import { hostOf, matchHost, matchLogin, safeToFill } from "../src/match"

const key = (fill: number) => new Uint8Array(32).fill(fill)
const latin1 = (bytes: Uint8Array) => String.fromCharCode(...bytes)
const contains = (hay: Uint8Array, needle: string) => latin1(hay).includes(needle)

describe("seal", () => {
  it("opens what it sealed", () => {
    const sealed = seal(key(1), utf8("geheim"), "here")
    expect(open(key(1), sealed, "here")).toEqual(utf8("geheim"))
  })

  it("never seals the same way twice", () => {
    expect(seal(key(1), utf8("x"), "here")).not.toBe(seal(key(1), utf8("x"), "here"))
  })

  it("refuses the wrong key, the wrong place and a changed value", () => {
    const sealed = seal(key(1), utf8("geheim"), "here")
    expect(() => open(key(2), sealed, "here")).toThrow(SealError)
    expect(() => open(key(1), sealed, "there")).toThrow(SealError)
    const bytes = fromBase64(sealed)
    bytes[bytes.length - 1] ^= 1
    expect(() => open(key(1), toBase64(bytes), "here")).toThrow(SealError)
    expect(() => open(key(1), "not base64!", "here")).toThrow(SealError)
    expect(() => open(key(1), "", "here")).toThrow(SealError)
  })

  it("does not contain the plaintext", () => {
    const sealed = fromBase64(seal(key(1), utf8("hunter2hunter2"), "here"))
    expect(contains(sealed, "hunter2")).toBe(false)
  })
})

describe("recovery key", () => {
  it("reads back what it wrote, however it is typed", () => {
    const secret = newRecoverySecret()
    const text = formatRecoveryKey(secret)
    expect(text).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){9}[0-9A-HJKMNP-TV-Z]{4}$/)
    expect(parseRecoveryKey(text)).toEqual(secret)
    expect(parseRecoveryKey(text.toLowerCase().replaceAll("-", " "))).toEqual(secret)
  })

  it("catches a typo", () => {
    const text = formatRecoveryKey(new Uint8Array(23).fill(9))
    const swapped = (text[0] === "A" ? "B" : "A") + text.slice(1)
    expect(parseRecoveryKey(swapped)).toBeNull()
    expect(parseRecoveryKey(text.slice(1))).toBeNull()
    expect(parseRecoveryKey("")).toBeNull()
  })
})

describe("account", () => {
  it("opens with the master password, and not with another", async () => {
    const account = await createAccount("user-1", "correct horse battery")
    const good = await deriveFromPassword("correct horse battery", account.password.kdf)
    expect(toBase64(good.authKey)).toBe(account.password.authKey)
    expect(openAccountKey("user-1", good.wrapKey, account.password.wrappedAccountKey)).toEqual(account.accountKey)

    const bad = await deriveFromPassword("correct horse batterx", account.password.kdf)
    expect(toBase64(bad.authKey)).not.toBe(account.password.authKey)
    expect(() => openAccountKey("user-1", bad.wrapKey, account.password.wrappedAccountKey)).toThrow(SealError)
    // Another person's sealed key can't be put in this one's place.
    expect(() => openAccountKey("user-2", good.wrapKey, account.password.wrappedAccountKey)).toThrow(SealError)
  })

  it("keeps the auth key apart from the key that opens the vault", async () => {
    const account = await createAccount("user-1", "correct horse battery")
    expect(() =>
      openAccountKey("user-1", fromBase64(account.password.authKey), account.password.wrappedAccountKey)
    ).toThrow(SealError)
  })

  it("opens with the recovery key", async () => {
    const account = await createAccount("user-1", "correct horse battery")
    const secret = parseRecoveryKey(account.recoveryKey)!
    const keys = deriveFromRecovery(secret)
    expect(toBase64(keys.authKey)).toBe(account.recovery.authKey)
    expect(openAccountKeyByRecovery("user-1", keys.wrapKey, account.recovery.wrappedAccountKey)).toEqual(
      account.accountKey
    )
    expect(readRecoveryKey("user-1", account.accountKey, account.recovery.wrappedRecoveryKey)).toBe(
      account.recoveryKey
    )
  })

  it("changes the master password without touching the account key", async () => {
    const account = await createAccount("user-1", "old password here")
    const lock = await changePassword("user-1", "new password here", account.accountKey)
    expect(lock.kdf.salt).not.toBe(account.password.kdf.salt)
    const keys = await deriveFromPassword("new password here", lock.kdf)
    expect(openAccountKey("user-1", keys.wrapKey, lock.wrappedAccountKey)).toEqual(account.accountKey)
    const old = await deriveFromPassword("old password here", lock.kdf)
    expect(() => openAccountKey("user-1", old.wrapKey, lock.wrappedAccountKey)).toThrow(SealError)
  })

  it("renews the recovery key", async () => {
    const account = await createAccount("user-1", "correct horse battery")
    const renewed = renewRecoveryKey("user-1", account.accountKey)
    expect(renewed.recoveryKey).not.toBe(account.recoveryKey)
    const oldKeys = deriveFromRecovery(parseRecoveryKey(account.recoveryKey)!)
    expect(() => openAccountKeyByRecovery("user-1", oldKeys.wrapKey, renewed.lock.wrappedAccountKey)).toThrow(
      SealError
    )
  })

  it("sends nothing that holds the password or the account key in the clear", async () => {
    const account = await createAccount("user-1", "correct horse battery")
    const { accountKey, recoveryKey, ...sent } = account
    const wire = JSON.stringify(sent)
    expect(wire).not.toContain("correct horse")
    expect(wire).not.toContain(toBase64(accountKey))
    expect(wire).not.toContain(recoveryKey)
  })

  it("refuses weakened or absurd derivation settings", () => {
    const salt = toBase64(new Uint8Array(16))
    expect(validKdf({ alg: "argon2id", m: 65536, t: 3, p: 1, salt })).toBe(true)
    expect(validKdf({ alg: "argon2id", m: 8, t: 3, p: 1, salt })).toBe(false)
    expect(validKdf({ alg: "argon2id", m: 65536, t: 1, p: 1, salt })).toBe(false)
    expect(validKdf({ alg: "argon2id", m: 2 ** 30, t: 3, p: 1, salt })).toBe(false)
    expect(validKdf({ alg: "argon2id", m: 65536, t: 3, p: 1, salt: "" })).toBe(false)
    expect(validKdf({ alg: "pbkdf2" as "argon2id", m: 65536, t: 3, p: 1, salt })).toBe(false)
  })
})

describe("vaults and items", () => {
  const login: VaultItem = {
    type: "login",
    title: "GitHub",
    username: "jorn",
    password: "s3cret-påsswörd",
    urls: ["https://github.com"],
    totp: "",
    passkeys: [],
    signIns: [],
    notes: "",
    fields: [],
    favorite: false,
    group: "",
    history: [],
  }

  it("seals a vault key for its owner", () => {
    const accountKey = key(7)
    const { vaultKey, wrappedKey } = createVaultKey("user-1", "vault-1", accountKey)
    expect(openVaultKey("user-1", "vault-1", accountKey, wrappedKey)).toEqual(vaultKey)
    expect(() => openVaultKey("user-1", "vault-2", accountKey, wrappedKey)).toThrow(SealError)
  })

  it("opens an item only where and as it was sealed", () => {
    const sealed = sealItem(key(3), "vault-1", "item-1", 1, login)
    expect(openItem(key(3), "vault-1", "item-1", 1, sealed)).toEqual(login)
    // The kind of a field is kept, also one only a newer version knows.
    const fields = [
      { label: "Verloopt", value: "2026-12-19", hidden: false, kind: "date" },
      { label: "Kleur", value: "rood", hidden: false, kind: "colour" },
    ]
    const own = { ...login, fields }
    expect(openItem(key(3), "v", "i", 1, sealItem(key(3), "v", "i", 1, own))).toEqual(own)
    expect(fields.map(fieldText)).toEqual(["19-12-2026", "rood"])
    expect(() => openItem(key(3), "vault-1", "item-2", 1, sealed)).toThrow(SealError)
    expect(() => openItem(key(3), "vault-2", "item-1", 1, sealed)).toThrow(SealError)
    // An old revision handed back as the newest.
    expect(() => openItem(key(3), "vault-1", "item-1", 2, sealed)).toThrow(SealError)
  })

  it("hides the title, the address and the exact length", () => {
    const short = fromBase64(sealItem(key(3), "v", "i", 1, login))
    const longer = fromBase64(sealItem(key(3), "v", "i", 1, { ...login, password: "x".repeat(30) }))
    expect(short.length).toBe(longer.length)
    expect(contains(short, "github")).toBe(false)
  })
})

describe("generator", () => {
  it("makes passwords of the asked length with every chosen kind", () => {
    for (let i = 0; i < 200; i++) {
      const password = generatePassword({ ...GENERATOR_DEFAULTS, length: 8 })
      expect(password).toHaveLength(8)
      expect(password).toMatch(/[a-z]/)
      expect(password).toMatch(/[A-Z]/)
      expect(password).toMatch(/[0-9]/)
      expect(password).toMatch(/[^a-zA-Z0-9]/)
    }
  })

  it("keeps to the chosen kinds", () => {
    const digits = generatePassword({ ...GENERATOR_DEFAULTS, lower: false, upper: false, symbols: false })
    expect(digits).toMatch(/^[0-9]{24}$/)
    const clear = generatePassword({ ...GENERATOR_DEFAULTS, length: 128, noLookalikes: true })
    expect(clear).not.toMatch(/[0Oo1lI]/)
    expect(() =>
      generatePassword({ ...GENERATOR_DEFAULTS, lower: false, upper: false, digits: false, symbols: false })
    ).toThrow()
  })

  it("draws evenly", () => {
    const counts = new Array(7).fill(0)
    for (let i = 0; i < 70000; i++) counts[randomBelow(7)]++
    for (const count of counts) expect(Math.abs(count - 10000)).toBeLessThan(600)
    expect(generatorBits(GENERATOR_DEFAULTS)).toBeGreaterThan(128)
  })
})

describe("matching a login to a page", () => {
  it("fits the same site", () => {
    expect(matchHost("github.com", "https://github.com/login")).toBe("exact")
    expect(matchHost("https://www.github.com/session", "https://github.com")).toBe("exact")
    expect(matchHost("GitHub.com", "https://www.github.com")).toBe("exact")
    expect(matchHost("example.com", "https://login.example.com")).toBe("parent")
    expect(matchLogin(["other.org", "example.com", "login.example.com"], "https://login.example.com/x")).toBe("exact")
  })

  it("refuses look-alikes and other sites", () => {
    expect(matchHost("github.com", "https://github.com.evil.example")).toBeNull()
    expect(matchHost("github.com", "https://notgithub.com")).toBeNull()
    expect(matchHost("github.com", "https://evilgithub.com")).toBeNull()
    expect(matchHost("login.example.com", "https://example.com")).toBeNull()
    expect(matchHost("login.example.com", "https://other.example.com")).toBeNull()
    expect(matchHost("localhost", "https://evil.localhost")).toBeNull()
    expect(matchHost("10.0.0.1", "https://1.10.0.0.1")).toBeNull()
    expect(matchHost("", "https://example.com")).toBeNull()
    expect(matchHost("example.com", "chrome://settings")).toBeNull()
    expect(matchLogin([], "https://example.com")).toBeNull()
  })

  it("reads hosts, and only fills over https", () => {
    expect(hostOf("https://Example.com:8443/path")).toBe("example.com")
    expect(hostOf("javascript:alert(1)")).toBeNull()
    expect(safeToFill("https://example.com")).toBe(true)
    expect(safeToFill("http://example.com")).toBe(false)
    expect(safeToFill("http://localhost:3000")).toBe(true)
    expect(safeToFill("about:blank")).toBe(false)
  })
})

describe("passphrase", () => {
  it("draws words from the list", () => {
    expect(new Set(WORDS).size).toBe(7772)
    const phrase = generatePassphrase()
    const words = phrase.split("-")
    expect(words).toHaveLength(5)
    for (const word of words) expect(WORDS).toContain(word)
    expect(generatePassphrase()).not.toBe(phrase)
    expect(generatePassphrase(6).split("-")).toHaveLength(6)
    expect(passphraseBits(5)).toBe(64)
    expect(() => generatePassphrase(2)).toThrow()
  })
})

describe("totp", () => {
  it("says whom an address is for", () => {
    expect(totpAbout("otpauth://totp/GitHub:sam?secret=A&issuer=GitHub")).toEqual({ issuer: "GitHub", account: "sam" })
    expect(totpAbout("otpauth://totp/Example%20BV%3A%20sam%40example.nl?secret=A")).toEqual({ issuer: "Example BV", account: "sam@example.nl" })
    expect(totpAbout("otpauth://totp/sam?secret=A")).toEqual({ issuer: "", account: "sam" })
    expect(totpAbout("GEZDGNBV")).toEqual({ issuer: "", account: "" })
  })

  // RFC 6238, appendix B.
  const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"

  it("matches the RFC's test values", () => {
    const config = parseTotp(`otpauth://totp/x?secret=${secret}&digits=8`)!
    expect(totpCode(config, 59_000).code).toBe("94287082")
    expect(totpCode(config, 1111111109_000).code).toBe("07081804")
    expect(totpCode(config, 20000000000_000).code).toBe("65353130")
    const sha256Secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA"
    const other = parseTotp(`otpauth://totp/x?secret=${sha256Secret}&digits=8&algorithm=SHA256`)!
    expect(totpCode(other, 59_000).code).toBe("46119246")
  })

  it("reads a bare secret and counts down", () => {
    const config = parseTotp("gezd gnbv gy3t qojq gezd gnbv gy3t qojq")!
    expect(totpCode(config, 59_000)).toEqual({ code: "287082", secondsLeft: 1 })
    expect(parseTotp("not a secret!")).toBeNull()
    expect(parseTotp("otpauth://hotp/x?secret=" + secret)).toBeNull()
    expect(parseTotp("")).toBeNull()
  })
})

describe("bridge", () => {
  it("passes vault keys from the app to the extension, for that one exchange only", async () => {
    const { newBridgeExchange, sealForBridge, openFromBridge, bridgeRequestSchema } = await import("../src/bridge")
    const payload = { userId: "user-1", vaultKeys: { "vault-1": toBase64(randomBytes(32)) } }
    const asker = newBridgeExchange()
    expect(bridgeRequestSchema.safeParse({ type: "unlock", userId: "user-1", publicKey: asker.publicKey, grant: asker.grant }).success).toBe(true)
    const answer = sealForBridge(asker.publicKey, payload)
    expect(answer.box).not.toContain(payload.vaultKeys["vault-1"])
    expect(openFromBridge(asker.secret, answer.publicKey, answer.box)).toEqual(payload)
    // Someone else's exchange, or a swapped public key, opens nothing.
    const other = newBridgeExchange()
    expect(() => openFromBridge(other.secret, answer.publicKey, answer.box)).toThrow()
    expect(() => openFromBridge(asker.secret, other.publicKey, answer.box)).toThrow()
    // The token and what the app is shown of it differ, and each exchange has its own.
    expect(asker.grant).not.toBe(asker.token)
    expect(other.token).not.toBe(asker.token)
  })
})
