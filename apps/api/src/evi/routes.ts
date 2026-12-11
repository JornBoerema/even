import { activeOrganization } from "../lib/organization"
import { Hono, type Context } from "hono"
import { every } from "hono/combine"
import { z } from "zod"
import { languageOf, msg } from "../i18n"
import { requireAppAccess } from "../lib/access"
import { AiBudgetError, aiAllowance } from "../lib/ai"
import { overLimit, TooManyError } from "../lib/limit"
import { report } from "../lib/report"
import { noStore, requireSession as signedIn, requireTrustedOrigin, type AppEnv } from "../lib/session"
import {
  EviChatNotFoundError,
  EviFailedError,
  EviNotConfiguredError,
  deleteChat,
  listChats,
  readChat,
  renameChat,
  streamReply,
} from "./chat-server"
import { readMailMessage, readMailPreview } from "./mail-tools"
import { markDraftSent } from "./mail-drafts"

/**
 * Evi, the assistant: conversations with a language model, kept per person.
 * It comes with Even mailen, so the same invitation or subscription lets you in.
 */
const requireSession = every(signedIn, requireAppAccess("mail"))

const chatId = z.uuid()
const replyBody = z.object({ content: z.string().trim().min(1).max(20_000).optional() })
const renameBody = z.object({ title: z.string().trim().min(1).max(200) })

async function readBody<T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T> | null> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null))
  return parsed.success ? parsed.data : null
}

function failure(c: Context, error: unknown) {
  if (error instanceof EviChatNotFoundError) return c.json({ error: msg(c, "eviChatGone") }, 404)
  if (error instanceof EviNotConfiguredError) return c.json({ error: msg(c, "eviUnavailable") }, 503)
  if (error instanceof AiBudgetError) return c.json({ error: msg(c, "aiLimitReached"), aiLimit: true }, 429)
  if (error instanceof TooManyError) return c.json({ error: msg(c, error.messageKey) }, 429)
  if (!(error instanceof EviFailedError)) report("Evi request failed", error)
  return c.json({ error: msg(c, "eviFailed") }, 502)
}

/** Read from the address, checked: anything else is no conversation of anyone's. */
const idOf = (c: Context) => {
  const parsed = chatId.safeParse(c.req.param("id"))
  if (!parsed.success) throw new EviChatNotFoundError()
  return parsed.data
}

export const eviRoutes = new Hono<AppEnv>()

eviRoutes.get("/chats", requireSession, async (c) =>
  c.json({ chats: await listChats(c.get("session").user.id) }, 200, noStore)
)

// The person's own month: shown in the settings, so the limit is never a surprise.
eviRoutes.get("/usage", requireSession, async (c) => c.json(await aiAllowance(c.get("session").user.id), 200, noStore))

// A mail Evi pointed at, from the text kept for Evi, for a quick look before opening it in Even mailen.
eviRoutes.get("/mail/:messageId", requireSession, async (c) => {
  try {
    const viewer = { userId: c.get("session").user.id, organizationId: await activeOrganization(c) }
    const mail = await readMailPreview(viewer, c.req.param("messageId").slice(0, 300))
    if (!mail) return c.json({ error: msg(c, "invalidRequest") }, 404)
    return c.json(mail, 200, noStore)
  } catch (error) {
    return failure(c, error)
  }
})

// The same mail as the provider has it, to show it as it looks; slower, so asked for apart.
eviRoutes.get("/mail/:messageId/full", requireSession, async (c) => {
  try {
    const viewer = { userId: c.get("session").user.id, organizationId: await activeOrganization(c) }
    const message = await readMailMessage(viewer, c.req.param("messageId").slice(0, 300))
    if (!message) return c.json({ error: msg(c, "invalidRequest") }, 404)
    return c.json({ message }, 200, noStore)
  } catch (error) {
    return failure(c, error)
  }
})

const sentDraftBody = z.object({
  accountId: z.string().min(1).max(200),
  from: z.string().max(320),
  to: z.array(z.object({ name: z.string().max(200).nullable(), email: z.email().max(320) })).max(100),
  cc: z.array(z.object({ name: z.string().max(200).nullable(), email: z.email().max(320) })).max(100),
  subject: z.string().max(900),
  body: z.string().max(100_000),
})

// A mail Evi wrote went out (through Even mailen's send route): the card shows it as sent from now on.
eviRoutes.post("/chats/:id/drafts/:draftId/sent", requireTrustedOrigin, requireSession, async (c) => {
  const body = await readBody(c, sentDraftBody)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  try {
    const found = await markDraftSent(c.get("session").user.id, idOf(c), c.req.param("draftId").slice(0, 100), body)
    if (!found) throw new EviChatNotFoundError()
    return c.json({ ok: true }, 200, noStore)
  } catch (error) {
    return failure(c, error)
  }
})

eviRoutes.get("/chats/:id", requireSession, async (c) => {
  try {
    return c.json(await readChat(c.get("session").user.id, idOf(c)), 200, noStore)
  } catch (error) {
    return failure(c, error)
  }
})

eviRoutes.patch("/chats/:id", requireTrustedOrigin, requireSession, async (c) => {
  const body = await readBody(c, renameBody)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  try {
    await renameChat(c.get("session").user.id, idOf(c), body.title)
    return c.json({ ok: true })
  } catch (error) {
    return failure(c, error)
  }
})

eviRoutes.delete("/chats/:id", requireTrustedOrigin, requireSession, async (c) => {
  try {
    await deleteChat(c.get("session").user.id, idOf(c))
    return c.json({ ok: true })
  } catch (error) {
    return failure(c, error)
  }
})

// The conversation is sent to a language model on request and kept for its owner only.
eviRoutes.post("/chats/:id/reply", requireTrustedOrigin, requireSession, async (c) => {
  const body = await readBody(c, replyBody)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  try {
    const user = c.get("session").user
    if (await overLimit(`evi:${user.id}`, 20, 60_000)) throw new TooManyError("aiTooFast")
    const stream = await streamReply({
      userId: user.id,
      userName: user.name ?? "",
      language: languageOf(c),
      chatId: idOf(c),
      content: body.content,
      organizationId: await activeOrganization(c),
    })
    // One JSON event per line as it is written, never buffered on the way.
    return c.body(stream, 200, { ...noStore, "Content-Type": "application/x-ndjson; charset=utf-8", "X-Accel-Buffering": "no" })
  } catch (error) {
    return failure(c, error)
  }
})
