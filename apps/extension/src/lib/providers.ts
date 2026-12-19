import { ownHost, PROVIDERS, type ProviderKey } from "@even/vault-core/providers"

/*
 * Finds a page's "Sign in with Google" buttons, and those of the other providers.
 * Runs in the content script's own world. It goes by what a button says, word for
 * word: a link to an article about signing in with Google has more to say.
 */

const BUTTONS = 'button, a, [role="button"], input[type="submit"], input[type="button"], input[type="image"]'
/** Google's own button is a frame of Google's: its press can't be seen, nor done for someone. */
const GOOGLE_FRAME = 'iframe[src^="https://accounts.google.com/gsi/button"]'

const set = (words: string) => new Set(words.split(" "))
const NAMES: Record<ProviderKey, Set<string>> = {
  google: set("google"),
  apple: set("apple"),
  microsoft: set("microsoft 365 office azure entra"),
  github: set("github"),
  facebook: set("facebook"),
  linkedin: set("linkedin"),
  x: set("x twitter"),
  gitlab: set("gitlab"),
  discord: set("discord"),
  slack: set("slack"),
  amazon: set("amazon"),
  paypal: set("paypal"),
}
const SIGN_IN = set(
  "sign signin signup log login logon register join inloggen aanmelden meld registreren registreer anmelden einloggen registrieren connecter connexion iniciar sesión acceder entrar accedi"
)
/** "Continue with PayPal" pays: for those two it takes a word of the kind above. */
const CONTINUE = set("continue proceed doorgaan verder weiter fortfahren continuer continuar continua")
const SHOPS = set("paypal amazon")
const FILLER = set("in on up ga aan gaan with using use via through by met door gebruik mit über avec con com your you je jouw uw the een se account id or of")
/** An address that starts a sign-in, in a link that says no more than a name. */
const STARTS = /oauth|openid|saml|sso|auth|log-?in|sign-?in|connect/i

const visible = (element: Element) => {
  const box = element.getBoundingClientRect()
  return box.width > 8 && box.height > 8 && getComputedStyle(element).visibility !== "hidden"
}

/** What a button says: its text, or else the name it or its picture has for who can't see it. */
function says(button: Element) {
  const text = button instanceof HTMLInputElement ? button.value || button.alt : (button.textContent ?? "")
  if (text.length > 200) return []
  const name = text.trim() || button.getAttribute("aria-label") || button.getAttribute("title") || button.querySelector("img[alt]")?.getAttribute("alt") || button.querySelector("svg title")?.textContent || ""
  return Array.from(new Set(name.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []))
}

/** The provider this button signs in with, if that is what it is for. `fields`: the page asks for a password too. */
function providerOf(button: Element, fields: boolean): ProviderKey | null {
  const words = says(button)
  if (!words.length || words.length > 9) return null
  const found = PROVIDERS.find(({ key }) => words.some((word) => NAMES[key].has(word)))?.key
  if (!found || ownHost(found, location.hostname)) return null
  if (!words.every((word) => NAMES[found].has(word) || SIGN_IN.has(word) || CONTINUE.has(word) || FILLER.has(word))) return null
  if (words.some((word) => SIGN_IN.has(word) || (CONTINUE.has(word) && !SHOPS.has(found)))) return found
  if (words.some((word) => CONTINUE.has(word))) return null
  // Only a name. Beside a password field that is enough, but not for a link to the provider's own pages, or the x that closes something.
  if (!fields || words.join() === "x") return null
  return button instanceof HTMLAnchorElement && !STARTS.test(button.href) ? null : found
}

/** The page's buttons, one for each provider. */
export function providerButtons(fields: boolean) {
  const found = new Map<ProviderKey, HTMLElement>()
  for (const button of document.querySelectorAll<HTMLElement>(BUTTONS)) {
    const provider = providerOf(button, fields)
    if (provider && !found.has(provider) && visible(button)) found.set(provider, button)
  }
  if (!found.has("google") && !ownHost("google", location.hostname)) {
    const frame = Array.from(document.querySelectorAll<HTMLElement>(GOOGLE_FRAME)).find(visible)
    if (frame) found.set("google", frame)
  }
  return found
}

/** The provider whose button this press was on. */
export function pressedProvider(event: Event, fields: boolean) {
  const target = event.composedPath()[0]
  const button = target instanceof Element ? target.closest(BUTTONS) : null
  return button && providerOf(button, fields)
}

/** Whether the page just lost its focus to Google's framed button, which is what pressing it does. */
export const inGoogleFrame = () => document.activeElement?.matches(GOOGLE_FRAME) === true && !ownHost("google", location.hostname)

/** Presses the site's own button. Google's framed one can only be brought into view. */
export function pressProvider(key: string, fields: boolean) {
  const button = Array.from(providerButtons(fields)).find(([provider]) => provider === key)?.[1]
  if (!button) return false
  if (button instanceof HTMLIFrameElement) {
    button.scrollIntoView({ block: "center" })
    return false
  }
  button.click()
  return true
}
