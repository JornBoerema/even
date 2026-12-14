export type FillResult = { username: boolean; password: boolean } | { refused: "moved" | "frame" }

/**
 * Runs inside the page (in the content script's own world), once, when you ask
 * Even to fill in. Uses nothing from outside itself.
 *
 * It fills the sign-in fields that are visibly on the page, in the page's own top
 * frame, and only if the page is still the site the login was matched to: a page
 * that navigated in the meantime gets nothing.
 */
export function fillLogin(expectedHost: string, username: string, password: string, submit: boolean): FillResult {
  if (window.top !== window) return { refused: "frame" }
  if (location.hostname.toLowerCase().replace(/\.$/, "") !== expectedHost) return { refused: "moved" }

  const visible = (input: HTMLInputElement) => {
    if (input.disabled || input.readOnly) return false
    const box = input.getBoundingClientRect()
    const style = getComputedStyle(input)
    return box.width > 8 && box.height > 8 && style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity) > 0.05
  }
  const inputs = Array.from(document.querySelectorAll("input")).filter(visible)
  const isText = (input: HTMLInputElement) => ["text", "email", "tel", ""].includes(input.type.toLowerCase())
  const looksLikeUser = (input: HTMLInputElement) =>
    /user|e-?mail|login|account|ident|gebruiker/i.test(`${input.autocomplete} ${input.name} ${input.id} ${input.type}`)

  // The way a person types: frameworks only notice a value that arrives with these events.
  const type = (input: HTMLInputElement, value: string) => {
    input.focus()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
    if (setter) setter.call(input, value)
    else input.value = value
    input.dispatchEvent(new Event("input", { bubbles: true }))
    input.dispatchEvent(new Event("change", { bubbles: true }))
  }

  const passwords = inputs.filter((input) => input.type.toLowerCase() === "password")
  // A sign-in form's password, not the "choose a new password" of a sign-up form.
  const passwordField = passwords.find((input) => input.autocomplete !== "new-password") ?? passwords[0] ?? null

  let userField: HTMLInputElement | null = null
  if (passwordField) {
    // The last text field before the password, in the same form when there is one.
    const before = inputs.filter(
      (input) =>
        isText(input) &&
        input.form === passwordField.form &&
        Boolean(input.compareDocumentPosition(passwordField) & Node.DOCUMENT_POSITION_FOLLOWING)
    )
    userField = before[before.length - 1] ?? null
  } else {
    // A first step that only asks who you are.
    const texts = inputs.filter(isText)
    userField = texts.find(looksLikeUser) ?? (texts.length === 1 ? texts[0]! : null)
  }

  const filled = { username: false, password: false }
  if (userField && username) {
    type(userField, username)
    filled.username = true
  }
  if (passwordField && password) {
    type(passwordField, password)
    filled.password = true
  }
  // "Sign in" from Even's bar also sends the form, the way pressing its own button would.
  const form = passwordField?.form
  if (submit && form && filled.password) {
    const button = Array.from(form.querySelectorAll<HTMLElement>("button[type=submit], input[type=submit], button:not([type])")).find(
      (candidate) => candidate.getBoundingClientRect().width > 8 && !(candidate as HTMLButtonElement).disabled
    )
    // A moment later, so the page has taken in what was typed.
    setTimeout(() => (button ? button.click() : form.requestSubmit()), 120)
  }
  return filled
}
