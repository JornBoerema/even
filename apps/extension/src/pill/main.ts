import "./pill.css"
import type { FillAnswer, Message, PasskeyUse, PillItem, PillOffer, PillPasskey } from "@/background"
import { providerName } from "@even/vault-core/providers"

/**
 * Even's bar above a sign-in page. A page of the extension, shown in a frame by
 * content.ts: the site around it can't read it or press its button. It shows which
 * login fits (never the password) and asks the background to fill it in. After
 * signing in with a login the vault doesn't have, it offers to save that one, also
 * when that was with Google or another provider. For
 * a locked vault it only offers to unlock. On a page that asks for a two-factor
 * code it offers that, for the logins that have one. And when the site asks for a
 * passkey, it asks where a new one should go, or which one to sign in with; closed,
 * it leaves that to the browser.
 */

const nl = navigator.language.toLowerCase().startsWith("nl")
const t = nl
  ? {
      signIn: "Inloggen",
      close: "Sluiten",
      choose: "Andere login kiezen",
      untitled: "Naamloos",
      noFields: "Geen inlogvelden gevonden",
      code: "Tweestapscode",
      fillCode: "Code invullen",
      noCodeField: "Geen codeveld gevonden",
      failed: "Invullen is niet gelukt",
      codeCopied: "Tweestapscode gekopieerd",
      saveTitle: "Login bewaren?",
      updateTitle: "Wachtwoord bijwerken?",
      throughTitle: (name: string) => `${name}-login bewaren?`,
      through: (name: string) => `Met ${name}`,
      pickProvider: (name: string) => `Kies ${name} op de site zelf`,
      save: "Bewaren",
      update: "Bijwerken",
      saved: "Bewaard in je kluis",
      saveFailed: "Bewaren is niet gelukt",
      lockedTitle: "Kluis op slot",
      lockedBody: "Ontgrendel in Even inloggen",
      unlock: "Ontgrendelen",
      passkey: "Passkey",
      passkeyTitle: "Passkey bewaren?",
      passkeyIn: "In",
      passkeyNew: "Als nieuwe login",
      newLogin: "Nieuwe login",
      choosePlace: "Andere plek kiezen",
      passkeySaved: "Passkey bewaard",
      passkeyFailed: "Inloggen is niet gelukt",
      passkeyKnown: "Je hebt hier al een passkey",
      ok: "Oké",
    }
  : {
      signIn: "Sign in",
      close: "Close",
      choose: "Choose another login",
      untitled: "Untitled",
      noFields: "No sign-in fields found",
      code: "Two-factor code",
      fillCode: "Fill in code",
      noCodeField: "No field for the code found",
      failed: "Couldn't fill in",
      codeCopied: "Two-factor code copied",
      saveTitle: "Save this login?",
      updateTitle: "Update the password?",
      throughTitle: (name: string) => `Save ${name} sign-in?`,
      through: (name: string) => `With ${name}`,
      pickProvider: (name: string) => `Choose ${name} on the site itself`,
      save: "Save",
      update: "Update",
      saved: "Saved in your vault",
      saveFailed: "Couldn't save",
      lockedTitle: "Vault is locked",
      lockedBody: "Unlock it in Even inloggen",
      unlock: "Unlock",
      passkey: "Passkey",
      passkeyTitle: "Save a passkey?",
      passkeyIn: "In",
      passkeyNew: "As a new login",
      newLogin: "New login",
      choosePlace: "Choose another place",
      passkeySaved: "Passkey saved",
      passkeyFailed: "Couldn't sign in",
      passkeyKnown: "You already have a passkey here",
      ok: "OK",
    }

const send = <T>(message: Message) => chrome.runtime.sendMessage(message) as Promise<T | undefined>
const root = document.getElementById("root")!
/** Said by content.ts in the frame's address: whether the computer is dark, and whether the page asks for a code or a passkey. */
const about = location.hash.slice(1).split(",")
const forCode = about.includes("code")
const forPasskey = about.includes("passkey")
/** The page has no fields, only buttons such as "Sign in with Google". */
const forThrough = about.includes("through")
document.documentElement.lang = nl ? "nl" : "en"
document.documentElement.classList.toggle("dark", about.includes("dark"))

const ICONS = {
  close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  chevron: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5"/></svg>',
  plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const node = document.createElement(tag)
  node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

const initials = (title: string) => {
  const words = title.trim().split(/\s+/).filter(Boolean)
  return ((words[0]?.[0] ?? "") + (words.length > 1 ? words[1]![0] : (words[0]?.[1] ?? ""))).toUpperCase() || "?"
}
/** A colour of its own per login, always the same one. */
const hueOf = (text: string) => Array.from(text).reduce((sum, char) => (sum * 31 + char.codePointAt(0)!) % 360, 7)

function avatar(item: PillItem) {
  if (!item.id) {
    const node = el("span", "avatar is-new")
    node.innerHTML = ICONS.plus
    return node
  }
  const node = el("span", "avatar", initials(item.title))
  node.style.setProperty("--hue", String(hueOf(item.title)))
  node.setAttribute("aria-hidden", "true")
  return node
}

let offer: PillOffer | null = null
let passkey: PillPasskey | null = null
let locked = false
let items: PillItem[] = []
let chosen = 0
let listOpen = false
let busy = false
let note = ""
let done = false

function close(dismiss: boolean) {
  void send({ type: "pill-close", dismiss })
}

/** No passkey from Even: the bar goes, and the browser's own take over. */
async function leave(known = false) {
  if (busy || done) return
  await send({ type: "passkey-leave", known }).catch(() => {})
  close(!known)
}
const dismiss = () => (forPasskey ? void leave() : close(true))

/** The passkey is made or used in the app; the site hears it from the background. */
async function confirmPasskey() {
  const item = items[chosen]
  if (!item || busy || done) return
  busy = true
  listOpen = false
  note = ""
  render()
  const answer = await send<PasskeyUse>({ type: "passkey-use", itemId: item.id || null, credentialId: item.credentialId }).catch(() => undefined)
  busy = false
  if (answer?.ok) {
    done = true
    render()
    return void setTimeout(() => close(false), passkey?.kind === "create" ? 1400 : 500)
  }
  if (answer?.reason === "gone") return close(false)
  if (answer?.reason === "locked") return void ask()
  note = passkey?.kind === "create" ? t.saveFailed : t.passkeyFailed
  render()
}

/** What the site wants, and what the vault has for it. Nothing (any more): the bar goes. */
async function ask(again = false) {
  passkey = (await send<PillPasskey | null>({ type: "pill-passkey", again }).catch(() => undefined)) ?? null
  if (!passkey) return close(false)
  const still = locked
  locked = passkey.kind === "locked"
  if (still && locked) return
  if (passkey.kind === "get") items = passkey.items
  if (passkey.kind === "create") {
    // Last, and chosen when no login there fits: one of its own.
    items = [...passkey.places, { id: "", title: t.newLogin, username: passkey.account }]
    const { place } = passkey
    chosen = place ? items.findIndex(({ id }) => id === place) : items.length - 1
  }
  render()
}

/** You are unlocking in the app: look for it, so the site's question goes on by itself. */
function waitForUnlock() {
  const until = Date.now() + 3 * 60_000
  const look = async () => {
    await ask(true)
    if (locked && Date.now() < until) setTimeout(() => void look(), 1500)
  }
  setTimeout(() => void look(), 1500)
}

async function signIn() {
  const item = items[chosen]
  if (!item || busy) return
  busy = true
  listOpen = false
  render()
  const answer = await send<FillAnswer>({ type: "fill", itemId: item.id, submit: true, provider: item.provider }).catch(() => undefined)
  busy = false
  if (answer?.ok && !("refused" in answer.result) && (answer.result.username || answer.result.password || answer.result.code || answer.result.pressed)) {
    done = true
    note = answer.codeCopied ? t.codeCopied : ""
    render()
    return void setTimeout(() => close(false), answer.codeCopied ? 1800 : 500)
  }
  // The vault locked in the meantime: nothing to offer any more.
  if (answer && !answer.ok && answer.reason === "locked") return close(false)
  note = answer?.ok && item.provider ? t.pickProvider(providerName(item.provider)) : answer?.ok ? (forCode ? t.noCodeField : t.noFields) : t.failed
  render()
  setTimeout(() => {
    note = ""
    render()
  }, 2600)
}

async function saveOffer() {
  if (busy) return
  busy = true
  render()
  const answer = await send<{ ok: boolean }>({ type: "offer-save" }).catch(() => undefined)
  busy = false
  if (answer?.ok) {
    done = true
    note = t.saved
    render()
    return void setTimeout(() => close(false), 1400)
  }
  note = t.saveFailed
  render()
}

function closeButton(onClose: () => void) {
  const x = el("button", "close")
  x.type = "button"
  x.setAttribute("aria-label", t.close)
  x.title = t.close
  x.innerHTML = ICONS.close
  x.addEventListener("click", onClose)
  return x
}

function renderOffer(offer: PillOffer) {
  const bar = el("div", "bar")
  const who = el("div", "who")
  const mark = el("img", "avatar is-even")
  mark.src = "/icons/128.png"
  mark.alt = ""
  const text = el("span", "text")
  const about = [offer.username, offer.host].filter(Boolean).join(" · ")
  text.append(el("span", "title", offer.provider ? t.throughTitle(providerName(offer.provider)) : offer.kind === "update" ? t.updateTitle : t.saveTitle), el("span", note ? "sub is-note" : "sub", note || about))
  who.append(mark, text)
  const go = el("button", done ? "go is-done" : "go")
  go.type = "button"
  go.disabled = busy || done
  if (done) go.innerHTML = ICONS.check
  else go.textContent = offer.kind === "update" && !offer.provider ? t.update : t.save
  go.addEventListener("click", () => void saveOffer())
  bar.append(
    who,
    go,
    closeButton(() => {
      // No: forget what was typed.
      void send({ type: "offer-dismiss" })
      close(true)
    })
  )
  root.append(bar)
}

/** The vault is locked: it may have a login for this site. Its button brings the app to the front, to unlock it there. */
function renderLocked() {
  const bar = el("div", "bar")
  const who = el("div", "who")
  const mark = el("img", "avatar is-even")
  mark.src = "/icons/128.png"
  mark.alt = ""
  const text = el("span", "text")
  text.append(el("span", "title", t.lockedTitle), el("span", "sub", t.lockedBody))
  who.append(mark, text)
  const go = el("button", "go", t.unlock)
  go.type = "button"
  go.addEventListener("click", () => {
    void send({ type: "show-app" })
    if (!forPasskey || waits) return
    waits = true
    waitForUnlock()
  })
  bar.append(who, go, closeButton(dismiss))
  root.append(bar)
}
let waits = false

/** The site would make a second passkey for an account that has one in the vault. */
function renderKnown({ account, host }: { account: string; host: string }) {
  const bar = el("div", "bar")
  const who = el("div", "who")
  const mark = el("img", "avatar is-even")
  mark.src = "/icons/128.png"
  mark.alt = ""
  const text = el("span", "text")
  text.append(el("span", "title", t.passkeyKnown), el("span", "sub", [account, host].filter(Boolean).join(" · ")))
  who.append(mark, text)
  const go = el("button", "go", t.ok)
  go.type = "button"
  go.addEventListener("click", () => void leave(true))
  bar.append(who, go, closeButton(dismiss))
  root.append(bar)
}

/** The bar's second line: whose login, or where a new passkey goes. */
function under(item: PillItem) {
  if (passkey?.kind === "create") return [item.id ? `${t.passkeyIn} ${item.title || t.untitled}` : t.passkeyNew, item.username || passkey.account].filter(Boolean).join(" · ")
  return [forCode && t.code, item.credentialId && t.passkey, item.provider && t.through(providerName(item.provider)), item.username].filter(Boolean).join(" · ")
}

function render() {
  const item = items[chosen]
  root.replaceChildren()
  if (offer) return renderOffer(offer)
  if (locked) return renderLocked()
  if (passkey?.kind === "known") return renderKnown(passkey)
  if (!item) return
  const several = items.length > 1 && !done
  const saving = passkey?.kind === "create"

  const bar = el("div", "bar")
  const who = el(several ? "button" : "div", "who")
  if (several) {
    who.setAttribute("type", "button")
    who.setAttribute("aria-expanded", String(listOpen))
    who.setAttribute("aria-label", saving ? t.choosePlace : t.choose)
    who.addEventListener("click", () => {
      listOpen = !listOpen
      render()
    })
  }
  const text = el("span", "text")
  text.append(el("span", "title", saving ? (done ? t.passkeySaved : t.passkeyTitle) : item.title || t.untitled), el("span", note ? "sub is-note" : "sub", note || under(item)))
  who.append(avatar(item), text)
  if (several) {
    const chevron = el("span", "chevron")
    chevron.innerHTML = ICONS.chevron
    who.append(chevron)
  }

  const go = el("button", done ? "go is-done" : "go")
  go.type = "button"
  go.disabled = busy || done
  if (done) go.innerHTML = ICONS.check
  else go.textContent = saving ? t.save : forCode ? t.fillCode : t.signIn
  go.addEventListener("click", () => void (saving || item.credentialId ? confirmPasskey() : signIn()))

  bar.append(who, go, closeButton(dismiss))
  root.append(bar)

  if (several && listOpen) {
    const list = el("ul", "list")
    items.forEach((other, index) => {
      const row = el("li", "")
      const button = el("button", index === chosen ? "row is-chosen" : "row")
      button.type = "button"
      const rowText = el("span", "text")
      rowText.append(el("span", "title", other.title || t.untitled), el("span", "sub", saving ? other.username : [other.credentialId && t.passkey, other.provider && t.through(providerName(other.provider)), other.username].filter(Boolean).join(" · ")))
      button.append(avatar(other), rowText)
      button.addEventListener("click", () => {
        chosen = index
        listOpen = false
        note = ""
        render()
      })
      row.append(button)
      list.append(row)
    })
    root.append(list)
  }
}

// The frame is as tall as what is in it, so it never lies over the page for nothing.
new ResizeObserver(() => void send({ type: "pill-resize", height: Math.ceil(root.getBoundingClientRect().height) })).observe(root)
document.addEventListener("keydown", (event) => event.key === "Escape" && dismiss())

if (forPasskey) await ask()
else {
  const answer = await send<{ items: PillItem[]; offer: PillOffer | null; locked: boolean }>({ type: "pill-items", code: forCode, through: forThrough }).catch(() => undefined)
  items = answer?.items ?? []
  offer = answer?.offer ?? null
  locked = answer?.locked === true
  if (offer || items.length || locked) render()
  else close(false)
}
