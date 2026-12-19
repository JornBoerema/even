import { pressProvider } from "./providers"

/** What was typed into the page, or whether its button of a provider was pressed. */
export type FillResult = { username: boolean; password: boolean; code: boolean; pressed?: boolean } | { refused: "moved" | "frame" }

/** What the background hands over for one fill. Empty: not asked for, or the login has none. */
export type FillValues = { host: string; username: string; password: string; code: string; submit: boolean; /** Sign in with this one instead, by pressing the site's own button. */ provider?: string }

/*
 * Finds and fills the sign-in fields of a page. Runs in the content script's own
 * world.
 */

const typeOf = (input: HTMLInputElement) => input.type.toLowerCase()
const isText = (input: HTMLInputElement) => ["text", "email", "tel", ""].includes(typeOf(input))

/** Fields a person can see and type in. */
export function usable(input: HTMLInputElement) {
  if (input.disabled || input.readOnly) return false
  const box = input.getBoundingClientRect()
  const style = getComputedStyle(input)
  return box.width > 8 && box.height > 8 && style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity) > 0.05
}

const allInputs = () => Array.from(document.querySelectorAll("input")).filter(usable)

/** "authenticationCode" and "auth_code" as words. */
const words = (text: string) =>
  text
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .toLowerCase()

/** Words that say "the code of your authenticator app", or one just like it. */
const CODE =
  /\b(otp|totp|2 ?fa|mfa|tfa|otp ?(code|input|field)|one ?time ?(code|pass(word|code)?|pin)|(two|2|multi) ?(factor|step)|authenticator|auth(entication)? ?code|verif(y|ication) ?code|login ?code|security ?code|tweestaps\w*|tweefactor\w*|eenmalige?|(verificatie|authenticatie|inlog|beveiligings) ?code)\b/
/** Only with digits asked for: "code" alone can be anything. */
const MAYBE_CODE = /\b(code|passcode|token|pin ?code)\b/
const NOT_CODE =
  /\b(zip|postal|post ?code|coupon|promo\w*|discount|voucher|gift|referral|invit\w+|card|cc|cvc|cvv|csc|iban|country|captcha|backup|recovery|herstel\w*|korting\w*|uitnodiging\w*|cadeau\w*|landcode)\b/

/** What the page says about a field: its own names, and the words beside it. */
function about(input: HTMLInputElement) {
  const labelled = (input.getAttribute("aria-labelledby") ?? "").split(/\s+/).map((id) => (id && document.getElementById(id)?.textContent) || "")
  const labels = Array.from(input.labels ?? []).map((label) => label.textContent ?? "")
  return words([input.name, input.id, input.autocomplete, input.placeholder, input.getAttribute("aria-label") ?? "", ...labelled, ...labels].join(" ").slice(0, 600))
}

const asksDigits = (input: HTMLInputElement) =>
  ["tel", "number"].includes(typeOf(input)) || ["numeric", "decimal"].includes(input.inputMode) || /\\d|0-9/.test(input.pattern) || (input.maxLength >= 6 && input.maxLength <= 8)

function isCode(input: HTMLInputElement) {
  const complete = input.autocomplete.toLowerCase()
  if (complete.split(/\s+/).includes("one-time-code")) return true
  if (typeOf(input) === "email" || /username|email|current-password|new-password|cc-/.test(complete)) return false
  // Too short for a code: a card's, or one box of several.
  if (input.maxLength > 0 && input.maxLength < 6) return false
  const text = about(input)
  if (NOT_CODE.test(text)) return false
  return CODE.test(text) || (MAYBE_CODE.test(text) && asksDigits(input))
}

/** One box of a row that takes a digit each. */
const isBox = (input: HTMLInputElement) =>
  input.maxLength === 1 || (input.getBoundingClientRect().width <= 80 && (asksDigits(input) || input.autocomplete === "one-time-code"))

/** The field for a two-factor code; a row of boxes, one per digit, comes as all of them. Empty: none on the page. */
export function codeFields(): HTMLInputElement[] {
  const inputs = allInputs().filter((input) => isText(input) || ["number", "password"].includes(typeOf(input)))
  let row: HTMLInputElement[] = []
  for (const input of [...inputs, null]) {
    if (input && isBox(input) && (!row.length || row[0]!.form === input.form)) {
      row.push(input)
      continue
    }
    // Six to eight in a row; four is a PIN.
    if (row.length >= 6 && row.length <= 8 && row.some((box) => box.maxLength === 1 || box.autocomplete === "one-time-code")) return row
    row = input && isBox(input) ? [input] : []
  }
  const field = inputs.find((input) => input.autocomplete.toLowerCase().split(/\s+/).includes("one-time-code")) ?? inputs.find(isCode)
  // A box without its row: not something to put a whole code in.
  return field && field.maxLength !== 1 ? [field] : []
}

/** The page's sign-in fields, and its field for a code. */
function findFields() {
  const code = codeFields()
  const inputs = allInputs().filter((input) => !code.includes(input))
  const passwords = inputs.filter((input) => typeOf(input) === "password")
  // A sign-in form's password, not the "choose a new password" of a sign-up form.
  const password = passwords.find((input) => input.autocomplete !== "new-password") ?? passwords[0] ?? null
  let user: HTMLInputElement | null = null
  if (password) {
    // The last text field before the password, in the same form when there is one.
    const before = inputs.filter(
      (input) => isText(input) && input.form === password.form && Boolean(input.compareDocumentPosition(password) & Node.DOCUMENT_POSITION_FOLLOWING)
    )
    user = before[before.length - 1] ?? null
  } else if (!code.length) {
    // A first step that only asks who you are.
    const texts = inputs.filter(isText)
    user =
      texts.find((input) => /user|e-?mail|login|account|ident|gebruiker/i.test(`${input.autocomplete} ${input.name} ${input.id} ${input.type}`)) ??
      (texts.length === 1 ? texts[0]! : null)
  }
  return { code, password, user }
}

/** What this page would take, so nothing more is asked for than that. */
export function wanted() {
  const { code, password, user } = findFields()
  return { login: Boolean(password || user), code: code.length > 0 }
}

// The way a person types: frameworks only notice a value that arrives with these events.
function type(input: HTMLInputElement, value: string) {
  input.focus()
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
  if (setter) setter.call(input, value)
  else input.value = value
  input.dispatchEvent(new Event("input", { bubbles: true }))
  input.dispatchEvent(new Event("change", { bubbles: true }))
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function typeCode(fields: HTMLInputElement[], code: string) {
  if (fields.length === 1) return type(fields[0]!, code)
  for (const [index, field] of fields.entries()) {
    if (index >= code.length) break
    type(field, code[index]!)
    // The page moves on to the next box by itself: let it.
    await pause(15)
  }
}

/** Sends a form the way pressing its own button would. */
function send(form: HTMLFormElement) {
  const button = Array.from(form.querySelectorAll<HTMLElement>("button[type=submit], input[type=submit], button:not([type])")).find(
    (candidate) => candidate.getBoundingClientRect().width > 8
  )
  if (!button) form.requestSubmit()
  else if (!(button as HTMLButtonElement).disabled) button.click()
}

/**
 * Sends a code, unless the page did so itself at the last digit, as many do: the
 * same code sent twice is refused the second time.
 */
async function sendCode(field: HTMLInputElement) {
  const form = field.form
  if (!form) return
  const value = field.value
  let gone = false
  const going = () => (gone = true)
  document.addEventListener("submit", going, true)
  window.addEventListener("beforeunload", going)
  await pause(600)
  document.removeEventListener("submit", going, true)
  window.removeEventListener("beforeunload", going)
  if (!gone && field.isConnected && usable(field) && field.value === value) send(form)
}

/**
 * Fills a login in, once, when you ask Even to. Only fields that are visibly on
 * the page, in its own top frame, and only if the page is still the site the login
 * was matched to: a page that navigated in the meantime gets nothing.
 */
export async function fillLogin({ host, username, password, code, submit, provider }: FillValues): Promise<FillResult> {
  if (window.top !== window) return { refused: "frame" }
  if (location.hostname.toLowerCase().replace(/\.$/, "") !== host) return { refused: "moved" }
  const fields = findFields()
  if (provider) return { username: false, password: false, code: false, pressed: pressProvider(provider, fields.password !== null) }
  const filled = { username: false, password: false, code: false }
  if (fields.user && username) {
    type(fields.user, username)
    filled.username = true
  }
  if (fields.password && password) {
    type(fields.password, password)
    filled.password = true
  }
  if (fields.code.length && code && (fields.code.length === 1 || fields.code.length === code.length)) {
    await typeCode(fields.code, code)
    filled.code = true
  }
  if (submit) {
    const form = fields.password?.form
    // A moment later, so the page has taken in what was typed.
    if (form && filled.password) setTimeout(() => send(form), 120)
    // A row of boxes sends itself; pressing on would send the code twice.
    else if (filled.code && fields.code.length === 1) void sendCode(fields.code[0]!)
  }
  return filled
}
