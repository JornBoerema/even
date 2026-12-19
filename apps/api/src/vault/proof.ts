import { createHash, timingSafeEqual } from "node:crypto"
import type { z } from "zod"

/** The auth key is random-looking and long, so one plain hash keeps it safe at rest. */
export const hashOf = (authKey: string) => createHash("sha256").update(Buffer.from(authKey, "base64")).digest("hex")

export function sameHash(a: string, b: string) {
  const left = Buffer.from(a, "hex")
  const right = Buffer.from(b, "hex")
  return left.length === right.length && timingSafeEqual(left, right)
}

/** A request's body, or null when it isn't what was asked for. Never says what was wrong with it. */
export async function parse<T extends z.ZodType>(c: { req: { json: () => Promise<unknown> } }, schema: T) {
  const parsed = schema.safeParse(await c.req.json().catch(() => null))
  return parsed.success ? (parsed.data as z.infer<T>) : null
}
