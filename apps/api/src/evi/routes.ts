import { activeOrganization } from "../lib/organization"
import { isTimeZone } from "@even/mail-core/calendar-time"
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
import { failure as calendarFailure } from "../plan/routes"
import { applyChange, ChangeRefusedError } from "./calendar-changes"
import { readMailMessage, readMailPreview } from "./mail-tools"
import { updateWidget } from "./widgets"
import { getAuth } from "@even/auth/server"
import { env } from "../env"
import { applyAction } from "./plugin-actions"
import {
  disconnectPlugin,
  finishPluginConnect,
  isPluginId,
  listPlugins,
  PluginExpiredError,
  PluginNotConfiguredError,
  startPluginConnect,
} from "./plugins"

/**
 * Evi, the assistant: conversations with a language model, kept per person.
 * It comes with Even mailen, so the same invitation or subscription lets you in.
 */
const requireSession = every(signedIn, requireAppAccess("mail"))

const chatId = z.uuid()
const replyBody = z.object({
  content: z.string().trim().min(1).max(20_000).optional(),
  timeZone: z.string().max(100).optional(),
  shownCalendars: z.record(z.string().max(2200), z.boolean()).optional(),
  defaultCalendar: z.string().max(2200).optional(),
})
const applyBody = z.object({ op: z.enum(["confirm", "cancel", "undo"]) })
const actionBody = z.object({ op: z.enum(["confirm", "cancel"]) })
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

// A change Evi made to an event: confirmed or cancelled when it waits, taken back when done.
eviRoutes.post("/chats/:id/changes/:widgetId", requireTrustedOrigin, requireSession, async (c) => {
  const body = await readBody(c, applyBody)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  let id: string
  try {
    id = idOf(c)
  } catch (error) {
    return failure(c, error)
  }
  try {
    const viewer = { userId: c.get("session").user.id, organizationId: await activeOrganization(c) }
    const result = await applyChange(viewer, id, c.req.param("widgetId").slice(0, 100), body.op)
    if (result === "missing") return failure(c, new EviChatNotFoundError())
    if (result === "invalid") return c.json({ error: msg(c, "invalidRequest") }, 409)
    return c.json({ widget: result })
  } catch (error) {
    if (error instanceof ChangeRefusedError) return c.json({ error: msg(c, "invalidRequest") }, 409)
    return calendarFailure(c, error)
  }
})

// Plugins: services Evi reaches through their MCP server, connected by signing in there.
eviRoutes.get("/plugins", requireSession, async (c) =>
  c.json({ plugins: await listPlugins(c.get("session").user.id) }, 200, noStore)
)

eviRoutes.post("/plugins/:plugin/connect", requireTrustedOrigin, requireSession, async (c) => {
  const plugin = c.req.param("plugin")
  if (!isPluginId(plugin)) return c.json({ error: msg(c, "invalidRequest") }, 400)
  try {
    return c.json({ url: await startPluginConnect(c.get("session").user.id, plugin) }, 200, noStore)
  } catch (error) {
    if (error instanceof PluginNotConfiguredError) return c.json({ error: msg(c, "eviUnavailable") }, 503)
    report(`Evi plugin ${plugin}: connecting failed`, error)
    return c.json({ error: msg(c, "eviFailed") }, 502)
  }
})

// Reached by a top-level redirect from the service, so the outcome goes back to
// Evi in the address. The session must be the one that started the flow.
eviRoutes.get("/plugins/:plugin/callback", async (c) => {
  const plugin = c.req.param("plugin")
  const back = (result: string) =>
    c.redirect(`${env.appWebUrl}/evi/?${new URLSearchParams({ plugin: isPluginId(plugin) ? plugin : "", result })}`)
  const state = c.req.query("state")
  const code = c.req.query("code")
  if (c.req.query("error")) return back("denied")
  if (!isPluginId(plugin) || !state || !code) return back("failed")
  const session = await getAuth().api.getSession({ headers: c.req.raw.headers })
  if (!session) return back("session")
  try {
    await finishPluginConnect(session.user.id, plugin, state, code)
    return back("connected")
  } catch (error) {
    if (error instanceof PluginExpiredError) return back("expired")
    report(`Evi plugin ${plugin}: finishing the connect failed`, error)
    return back("failed")
  }
})

eviRoutes.delete("/plugins/:plugin", requireTrustedOrigin, requireSession, async (c) => {
  const plugin = c.req.param("plugin")
  if (!isPluginId(plugin)) return c.json({ error: msg(c, "invalidRequest") }, 400)
  await disconnectPlugin(c.get("session").user.id, plugin)
  return c.json({ ok: true })
})

// Something Evi wants to do in a plugin: done or dropped on the person's press.
eviRoutes.post("/chats/:id/actions/:widgetId", requireTrustedOrigin, requireSession, async (c) => {
  const body = await readBody(c, actionBody)
  if (!body) return c.json({ error: msg(c, "invalidRequest") }, 400)
  try {
    const result = await applyAction(c.get("session").user.id, idOf(c), c.req.param("widgetId").slice(0, 100), body.op)
    if (result === "missing") throw new EviChatNotFoundError()
    if (result === "invalid") return c.json({ error: msg(c, "invalidRequest") }, 409)
    return c.json({ widget: result }, 200, noStore)
  } catch (error) {
    return failure(c, error)
  }
})

// What the person did with a card (a mail sent, a task ticked, an event added): it shows that way from now on.
eviRoutes.post("/chats/:id/widgets/:widgetId", requireTrustedOrigin, requireSession, async (c) => {
  const body = await c.req.json().catch(() => null)
  try {
    const result = await updateWidget(c.get("session").user.id, idOf(c), c.req.param("widgetId").slice(0, 100), body)
    if (result === "missing") throw new EviChatNotFoundError()
    if (result === "invalid") return c.json({ error: msg(c, "invalidRequest") }, 400)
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
      timeZone: body.timeZone && isTimeZone(body.timeZone) ? body.timeZone : "Europe/Amsterdam",
      shownCalendars: body.shownCalendars,
      defaultCalendar: body.defaultCalendar,
    })
    // One JSON event per line as it is written, never buffered on the way.
    return c.body(stream, 200, { ...noStore, "Content-Type": "application/x-ndjson; charset=utf-8", "X-Accel-Buffering": "no" })
  } catch (error) {
    return failure(c, error)
  }
})
