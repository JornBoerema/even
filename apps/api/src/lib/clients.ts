import type { MiddlewareHandler } from "hono"

/**
 * Which app is asking and in which version: `desktop/0.1.44`, `web/61`,
 * `ios/1.3`. Sent by every client with every request (see identifyClient in
 * @even/auth/client).
 */
export const CLIENT_HEADER = "X-Even-Client"

/**
 * The oldest version of each client this API still answers. An older one gets
 * 426 and tells its user to update (the web app reloads itself).
 *
 * The API stays compatible with the previous release of every client: a
 * release only adds, and what it replaces goes a release later. Raise a
 * minimum in that later release, together with the removal, to the first
 * version that no longer needs what goes. By then that version is out, so
 * nobody is told to update to something that doesn't exist yet.
 *
 * web counts releases (the N of release-vN); desktop and ios are app versions.
 */
const MINIMUM: Record<string, string> = {
  desktop: "0.1.0",
  extension: "0",
  inloggen: "0",
  web: "0",
  ios: "0",
}

const numbers = (version: string) => version.split(".").map((part) => Number(part))

/** Whether a is older than b, part by part: 0.1.9 is older than 0.1.10. */
function older(a: string, b: string) {
  const [left, right] = [numbers(a), numbers(b)]
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0)
    if (difference) return difference < 0
  }
  return false
}

/**
 * Whether the client named in the header is too old to be answered. A client
 * that doesn't say (one from before this check) or a version that isn't a
 * number (`web/dev`, a local build) is let through.
 */
export function outdated(header: string | undefined, minimum = MINIMUM) {
  const [kind, version] = (header ?? "").split("/")
  const least = kind ? minimum[kind] : undefined
  if (!least || !version || !/^\d+(\.\d+)*$/.test(version)) return false
  return older(version, least)
}

/** Answers 426 to a client that is too old, before it reaches a route it no longer understands. */
export const requireCurrentClient: MiddlewareHandler = async (c, next) => {
  if (outdated(c.req.header(CLIENT_HEADER)))
    return c.json({ error: "This version of Even is too old. Update to continue.", code: "update_required" }, 426)
  await next()
}
