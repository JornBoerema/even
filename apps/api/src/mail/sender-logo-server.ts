import { resolveTxt } from "node:dns/promises"

/**
 * A sender's own logo, the way Gmail shows one: brands publish it under
 * `default._bimi.<domain>` (BIMI). Only the domain leaves the server, never the
 * reader or their address. The logo comes back as a data URL, so the app shows
 * it in an <img>, where an SVG can't run scripts or load anything else.
 */

/** Mail from people at these is personal; a brand logo there would be wrong. */
const PERSONAL = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "yahoo.com",
  "proton.me",
  "protonmail.com",
  "kpnmail.nl",
  "ziggo.nl",
  "hetnet.nl",
  "planet.nl",
  "home.nl",
])

const HOSTNAME = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?:\.(?!-)[a-z0-9-]{1,63})+$/
const MAX_BYTES = 64 * 1024
const TIMEOUT_MS = 4000
const KEEP_MS = 24 * 60 * 60 * 1000

/** Per function instance; the browser keeps the answer for days on top of this. */
const cache = new Map<string, { logo: string | null; at: number }>()

export function validDomain(domain: string) {
  return HOSTNAME.test(domain)
}

async function bimiLocation(domain: string): Promise<string | null> {
  try {
    const records = await resolveTxt(`default._bimi.${domain}`)
    for (const parts of records) {
      const record = parts.join("")
      if (!/^v=BIMI1\s*;/i.test(record)) continue
      const location = /(?:^|;)\s*l=([^;]*)/i.exec(record)?.[1]?.trim()
      return location?.startsWith("https://") ? location : null
    }
  } catch {
    // No record, or the lookup failed: the same to the reader.
  }
  return null
}

async function download(url: string): Promise<string | null> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "follow" })
    if (!response.ok) return null
    if (Number(response.headers.get("content-length") ?? 0) > MAX_BYTES) return null
    const body = await response.arrayBuffer()
    if (body.byteLength > MAX_BYTES) return null
    const svg = new TextDecoder().decode(body)
    if (!/<svg[\s>]/i.test(svg.slice(0, 2048))) return null
    return `data:image/svg+xml;base64,${Buffer.from(body).toString("base64")}`
  } catch {
    return null
  }
}

/** The logo for mail from `domain`, or null when it has none. */
export async function senderLogo(domain: string): Promise<string | null> {
  domain = domain.toLowerCase()
  if (PERSONAL.has(domain)) return null
  const kept = cache.get(domain)
  if (kept && Date.now() - kept.at < KEEP_MS) return kept.logo

  // news.spotify.com publishes nothing of its own; spotify.com does.
  const labels = domain.split(".")
  const parent = labels.length > 2 ? labels.slice(-2).join(".") : null
  const location = (await bimiLocation(domain)) ?? (parent && !PERSONAL.has(parent) ? await bimiLocation(parent) : null)
  const logo = location ? await download(location) : null

  if (cache.size > 2000) cache.clear()
  cache.set(domain, { logo, at: Date.now() })
  return logo
}
