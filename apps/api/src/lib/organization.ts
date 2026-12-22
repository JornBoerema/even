import type { Context } from "hono"
import { ensurePersonalOrganization } from "../todo/workspaces-server"
import type { AppEnv } from "./session"

/** Sent by older clients; still allowed by CORS so their requests pass, but never read. */
export const ORGANIZATION_HEADER = "X-Even-Organization"

/**
 * The organization a request works in: always the user's personal one. Older
 * clients still send X-Even-Organization; it is ignored.
 */
export function activeOrganization(c: Context<AppEnv>): Promise<string> {
  // Asked by the access check and the route alike: once per request.
  let found = resolved.get(c.req.raw)
  if (!found) {
    found = ensurePersonalOrganization(c.get("session").user.id)
    resolved.set(c.req.raw, found)
  }
  return found
}

const resolved = new WeakMap<Request, Promise<string>>()
