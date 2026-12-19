import "./pill.css"
import type { FillAnswer, Message, PillItem, PillOffer } from "@/background"

/**
 * Even's bar above a sign-in page. A page of the extension, shown in a frame by
 * content.ts: the site around it can't read it or press its button. It shows which
 * login fits (never the password) and asks the background to fill it in. After
 * signing in with a login the vault doesn't have, it offers to save that one. For
 * a locked vault it only offers to unlock. On a page that asks for a two-factor
 * code it offers that, for the logins that have one.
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
      save: "Bewaren",
      update: "Bijwerken",
      saved: "Bewaard in je kluis",
      saveFailed: "Bewaren is niet gelukt",
      lockedTitle: "Kluis op slot",
      lockedBody: "Ontgrendel in Even inloggen",
      unlock: "Ontgrendelen",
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
      save: "Save",
      update: "Update",
      saved: "Saved in your vault",
      saveFailed: "Couldn't save",
      lockedTitle: "Vault is locked",
      lockedBody: "Unlock it in Even inloggen",
      unlock: "Unlock",
    }

const send = <T>(message: Message) => chrome.runtime.sendMessage(message) as Promise<T | undefined>
const root = document.getElementById("root")!
/** Said by content.ts in the frame's address: whether the computer is dark, and whether the page asks for a code. */
const about = location.hash.slice(1).split(",")
const forCode = about.includes("code")
document.documentElement.lang = nl ? "nl" : "en"
document.documentElement.classList.toggle("dark", about.includes("dark"))

const ICONS = {
  close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  chevron: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5"/></svg>',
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
  const node = el("span", "avatar", initials(item.title))
  node.style.setProperty("--hue", String(hueOf(item.title)))
  node.setAttribute("aria-hidden", "true")
  return node
}

let offer: PillOffer | null = null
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

async function signIn() {
  const item = items[chosen]
  if (!item || busy) return
  busy = true
  listOpen = false
  render()
  const answer = await send<FillAnswer>({ type: "fill", itemId: item.id, submit: true }).catch(() => undefined)
  busy = false
  if (answer?.ok && !("refused" in answer.result) && (answer.result.username || answer.result.password || answer.result.code)) {
    done = true
    note = answer.codeCopied ? t.codeCopied : ""
    render()
    return void setTimeout(() => close(false), answer.codeCopied ? 1800 : 500)
  }
  // The vault locked in the meantime: nothing to offer any more.
  if (answer && !answer.ok && answer.reason === "locked") return close(false)
  note = answer?.ok ? (forCode ? t.noCodeField : t.noFields) : t.failed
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
  text.append(el("span", "title", offer.kind === "update" ? t.updateTitle : t.saveTitle), el("span", note ? "sub is-note" : "sub", note || about))
  who.append(mark, text)
  const go = el("button", done ? "go is-done" : "go")
  go.type = "button"
  go.disabled = busy || done
  if (done) go.innerHTML = ICONS.check
  else go.textContent = offer.kind === "update" ? t.update : t.save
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
  go.addEventListener("click", () => void send({ type: "show-app" }))
  bar.append(who, go, closeButton(() => close(true)))
  root.append(bar)
}

function render() {
  const item = items[chosen]
  root.replaceChildren()
  if (offer) return renderOffer(offer)
  if (locked) return renderLocked()
  if (!item) return
  const several = items.length > 1

  const bar = el("div", "bar")
  const who = el(several ? "button" : "div", "who")
  if (several) {
    who.setAttribute("type", "button")
    who.setAttribute("aria-expanded", String(listOpen))
    who.setAttribute("aria-label", t.choose)
    who.addEventListener("click", () => {
      listOpen = !listOpen
      render()
    })
  }
  const text = el("span", "text")
  text.append(el("span", "title", item.title || t.untitled), el("span", note ? "sub is-note" : "sub", note || (forCode ? [t.code, item.username].filter(Boolean).join(" · ") : item.username)))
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
  else go.textContent = forCode ? t.fillCode : t.signIn
  go.addEventListener("click", () => void signIn())

  bar.append(who, go, closeButton(() => close(true)))
  root.append(bar)

  if (several && listOpen) {
    const list = el("ul", "list")
    items.forEach((other, index) => {
      const row = el("li", "")
      const button = el("button", index === chosen ? "row is-chosen" : "row")
      button.type = "button"
      const rowText = el("span", "text")
      rowText.append(el("span", "title", other.title || t.untitled), el("span", "sub", other.username))
      button.append(avatar(other), rowText)
      button.addEventListener("click", () => {
        chosen = index
        listOpen = false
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
document.addEventListener("keydown", (event) => event.key === "Escape" && close(true))

const answer = await send<{ items: PillItem[]; offer: PillOffer | null; locked: boolean }>({ type: "pill-items", code: forCode }).catch(() => undefined)
items = answer?.items ?? []
offer = answer?.offer ?? null
locked = answer?.locked === true
if (offer || items.length || locked) render()
else close(false)
