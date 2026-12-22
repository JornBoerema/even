import { getDb } from "@even/db"
import { report } from "../lib/report"
import { callPluginTool, firstLink, isPluginId, PluginReauthError } from "./plugins"
import { readWidgets, type EviActionWidget, type EviWidget } from "./widgets"

/** What the card keeps of the service's answer. */
const MAX_CARD_RESULT = 4000

/**
 * The person's answer to something Evi wants to do in a plugin: done now, or
 * not at all. Only a card that still waits can be answered, and only once.
 */
export async function applyAction(userId: string, chatId: string, widgetId: string, op: "confirm" | "cancel") {
  const db = getDb()
  const chat = await db.eviChat.findUnique({ where: { id: chatId }, select: { userId: true } })
  if (!chat || chat.userId !== userId) return "missing" as const
  const messages = await db.eviMessage.findMany({ where: { chatId, role: "assistant" }, select: { id: true, widgets: true } })
  for (const message of messages) {
    const widgets = readWidgets(message.widgets)
    const widget = widgets.find((item): item is EviActionWidget => item.id === widgetId && item.kind === "action")
    if (!widget) continue
    if (widget.status !== "pending" || !isPluginId(widget.plugin)) return "invalid" as const
    // Claimed before the service is asked, so a second press can't do it twice.
    const claimed = await setWidget(message.id, true, widgetId, { status: op === "cancel" ? "cancelled" : "done" })
    if (!claimed) return "invalid" as const
    if (op === "cancel") return { ...widget, status: "cancelled" } satisfies EviActionWidget
    let next: EviActionWidget
    try {
      const result = await callPluginTool(userId, widget.plugin, widget.tool, widget.args)
      const link = firstLink(result.text, widget.plugin)
      next = {
        ...widget,
        status: result.failed ? "failed" : "done",
        result: result.text.slice(0, MAX_CARD_RESULT),
        ...(link && { link }),
      }
    } catch (error) {
      if (!(error instanceof PluginReauthError)) report(`Evi plugin action ${widget.plugin} failed`, error)
      next = { ...widget, status: "failed", result: error instanceof PluginReauthError ? "reauth" : undefined }
    }
    await setWidget(message.id, false, widgetId, next)
    return next
  }
  return "missing" as const
}

/**
 * Writes a card's new state; a claim only while the card still waits.
 */
async function setWidget(messageId: string, claim: boolean, widgetId: string, patch: Partial<EviActionWidget>) {
  const db = getDb()
  return db.$transaction(async (tx) => {
    // Held until written, so two presses at once are one after the other.
    await tx.$queryRaw`SELECT 1 FROM evi_messages WHERE id = ${messageId} FOR UPDATE`
    const row = await tx.eviMessage.findUnique({ where: { id: messageId }, select: { widgets: true } })
    const now = readWidgets(row?.widgets)
    const current = now.find((item) => item.id === widgetId)
    if (!current || (claim && (current.kind !== "action" || current.status !== "pending"))) return false
    const next = now.map((item) => (item.id === widgetId ? ({ ...item, ...patch } as EviWidget) : item))
    await tx.eviMessage.update({ where: { id: messageId }, data: { widgets: next } })
    return true
  })
}
