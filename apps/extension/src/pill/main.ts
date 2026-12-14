import "./pill.css"
import type { FillAnswer, Message, PillItem } from "@/background"

/**
 * Even's bar above a sign-in page. A page of the extension, shown in a frame by
 * content.ts: the site around it can't read it or press its button. It shows which
 * login fits (never the password) and asks the background to fill it in.
 */

const nl = navigator.language.toLowerCase().startsWith("nl")
const t = nl
  ? {
      signIn: "Inloggen",
      close: "Sluiten",
      choose: "Andere login kiezen",
      untitled: "Naamloos",
      noFields: "Geen inlogvelden gevonden",
      failed: "Invullen is niet gelukt",
      codeCopied: "Tweestapscode gekopieerd",
    }
  : {
      signIn: "Sign in",
      close: "Close",
      choose: "Choose another login",
      untitled: "Untitled",
      noFields: "No sign-in fields found",
      failed: "Couldn't fill in",
      codeCopied: "Two-factor code copied",
    }

const send = <T>(message: Message) => chrome.runtime.sendMessage(message) as Promise<T | undefined>
const root = document.getElementById("root")!
document.documentElement.lang = nl ? "nl" : "en"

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
  if (answer?.ok && !("refused" in answer.result) && (answer.result.username || answer.result.password)) {
    done = true
    note = answer.codeCopied ? t.codeCopied : ""
    render()
    return void setTimeout(() => close(false), answer.codeCopied ? 1800 : 500)
  }
  // The vault locked in the meantime: nothing to offer any more.
  if (answer && !answer.ok && answer.reason === "locked") return close(false)
  note = answer?.ok ? t.noFields : t.failed
  render()
  setTimeout(() => {
    note = ""
    render()
  }, 2600)
}

function render() {
  const item = items[chosen]
  root.replaceChildren()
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
  text.append(el("span", "title", item.title || t.untitled), el("span", note ? "sub is-note" : "sub", note || item.username))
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
  else go.textContent = t.signIn
  go.addEventListener("click", () => void signIn())

  const x = el("button", "close")
  x.type = "button"
  x.setAttribute("aria-label", t.close)
  x.title = t.close
  x.innerHTML = ICONS.close
  x.addEventListener("click", () => close(true))

  bar.append(who, go, x)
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

const answer = await send<{ items: PillItem[] }>({ type: "pill-items" }).catch(() => undefined)
items = answer?.items ?? []
if (items.length) render()
else close(false)
