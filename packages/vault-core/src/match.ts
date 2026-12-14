/**
 * Which logins belong to the page in front. Deliberately strict: a login is only
 * offered for filling on the site it was saved for, which is what keeps a
 * look-alike site from getting a password.
 */

/** The host of a saved web address or of a page, lower-case; null when it has none worth matching. */
export function hostOf(address: string) {
  const text = address.trim()
  if (!text) return null
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`)
    if (url.protocol !== "https:" && url.protocol !== "http:") return null
    return url.hostname.toLowerCase().replace(/\.$/, "") || null
  } catch {
    return null
  }
}

const bare = (host: string) => host.replace(/^www\./, "")

/**
 * How well a saved address fits a page:
 * - "exact": the same host ("www." aside);
 * - "parent": the page is a subdomain of the saved host (saved example.com, page login.example.com);
 * - null: not this site.
 *
 * A saved host of one label ("localhost") or an IP address only fits exactly. A
 * subdomain never fits its parent's page the other way round, and nothing is
 * guessed from look-alike names.
 */
export function matchHost(saved: string, page: string): "exact" | "parent" | null {
  const savedHost = hostOf(saved)
  const pageHost = hostOf(page)
  if (!savedHost || !pageHost) return null
  if (bare(savedHost) === bare(pageHost)) return "exact"
  const parent = bare(savedHost)
  const isName = parent.includes(".") && !/^[0-9.]+$/.test(parent) && !parent.includes(":")
  return isName && pageHost.endsWith(`.${parent}`) ? "parent" : null
}

/** The best fit of any of a login's addresses with the page. */
export function matchLogin(urls: string[], page: string) {
  let best: "exact" | "parent" | null = null
  for (const url of urls) {
    const fit = matchHost(url, page)
    if (fit === "exact") return "exact"
    if (fit) best = fit
  }
  return best
}

/** Whether a password may go into this page at all: over https, or on this computer itself. */
export function safeToFill(page: string) {
  try {
    const url = new URL(page)
    return url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
  } catch {
    return false
  }
}
