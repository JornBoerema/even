import { getDb } from "@even/db"
import type { CalendarEvent, CalendarEventInput } from "@even/mail-core/calendar-types"
import type { MailViewer } from "../mail/accounts-server"
import { createEvent, deleteEvent, updateEvent } from "../plan/calendar-server"
import { readWidgets, type EviChangeWidget, type EviEventSnapshot, type EviWidget } from "./widgets"

/**
 * Carrying out the changes Evi makes to events, and taking them back. Used by
 * the tools when they act at once, and by the card (confirm, undo).
 */

export class ChangeRefusedError extends Error {}

/** An instant as wall time in a zone, "2026-12-14T11:55". */
export function instantToWall(iso: string, timeZone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(iso))
      .map((part) => [part.type, part.value])
  )
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`
}

/** An event as read from the provider, in the person's wall time. */
export function snapshotOf(event: CalendarEvent, calendarName: string, timeZone: string): EviEventSnapshot {
  return {
    accountId: event.accountId,
    calendarId: event.calendarId,
    calendarName,
    eventId: event.id,
    title: event.title,
    start: event.allDay ? event.start : instantToWall(event.start, timeZone),
    end: event.allDay ? event.end : instantToWall(event.end, timeZone),
    allDay: event.allDay,
    location: event.location ?? "",
    description: event.description ?? "",
    // The mailbox itself is no guest of its own event.
    attendees: event.attendees.filter((person) => !person.self).map(({ email, name }) => ({ email, name })),
  }
}

const inputOf = (snapshot: EviEventSnapshot, timeZone: string): CalendarEventInput => ({
  title: snapshot.title,
  start: snapshot.start,
  end: snapshot.end,
  allDay: snapshot.allDay,
  timeZone,
  location: snapshot.location,
  description: snapshot.description,
  attendees: snapshot.attendees,
})

const refOf = (snapshot: EviEventSnapshot) => ({
  accountId: snapshot.accountId,
  calendarId: snapshot.calendarId,
  eventId: snapshot.eventId,
})

/** Puts an event in another calendar: a new one there, then the old one goes. */
async function move(viewer: MailViewer, from: EviEventSnapshot, to: EviEventSnapshot, timeZone: string) {
  const created = await createEvent(viewer, { accountId: to.accountId, calendarId: to.calendarId }, inputOf(to, timeZone))
  if (!created) throw new ChangeRefusedError("not created")
  try {
    await deleteEvent(viewer, refOf(from), false, timeZone)
  } catch (error) {
    // Never two of the same: take the new one away again.
    await deleteEvent(viewer, { accountId: to.accountId, calendarId: to.calendarId, eventId: created.id }, false, timeZone).catch(() => {})
    throw error
  }
  return { ...to, eventId: created.id }
}

/** Does what the card describes; answers the card as it stands after. */
export async function perform(viewer: MailViewer, widget: EviChangeWidget): Promise<EviChangeWidget> {
  const { before, after, timeZone } = widget
  if (widget.action === "delete") {
    await deleteEvent(viewer, refOf(before), Boolean(widget.series), timeZone)
    return { ...widget, status: "done" }
  }
  if (!after) throw new ChangeRefusedError("nothing to change to")
  if (widget.action === "move") return { ...widget, status: "done", after: await move(viewer, before, after, timeZone) }
  const updated = await updateEvent(viewer, refOf(before), inputOf(after, timeZone))
  return { ...widget, status: "done", after: { ...after, eventId: updated?.id ?? before.eventId } }
}

/** Takes a change back: the event as it was before. */
async function undo(viewer: MailViewer, widget: EviChangeWidget): Promise<EviChangeWidget> {
  const { before, after, timeZone } = widget
  if (widget.action === "delete") {
    if (widget.series || widget.invitation) throw new ChangeRefusedError("this can't be put back")
    const created = await createEvent(viewer, { accountId: before.accountId, calendarId: before.calendarId }, inputOf(before, timeZone))
    return { ...widget, status: "undone", before: { ...before, eventId: created?.id ?? before.eventId } }
  }
  if (!after) throw new ChangeRefusedError("nothing to undo")
  if (widget.action === "move") return { ...widget, status: "undone", before: await move(viewer, after, before, timeZone) }
  await updateEvent(viewer, refOf(after), inputOf(before, timeZone))
  return { ...widget, status: "undone" }
}

/**
 * What the person pressed on a change card: confirm or cancel one that waits,
 * or undo one that was done. Answers the card as it stands now.
 */
export async function applyChange(
  viewer: MailViewer,
  chatId: string,
  widgetId: string,
  op: "confirm" | "cancel" | "undo"
): Promise<EviChangeWidget | "missing" | "invalid"> {
  const db = getDb()
  const chat = await db.eviChat.findUnique({ where: { id: chatId }, select: { userId: true } })
  if (!chat || chat.userId !== viewer.userId) return "missing"
  const messages = await db.eviMessage.findMany({ where: { chatId, role: "assistant" }, select: { id: true, widgets: true } })
  for (const message of messages) {
    const widgets = readWidgets(message.widgets)
    const widget = widgets.find((item): item is EviChangeWidget => item.id === widgetId && item.kind === "change")
    if (!widget) continue
    let next: EviChangeWidget
    if (op === "confirm" && widget.status === "pending") next = await perform(viewer, widget)
    else if (op === "cancel" && widget.status === "pending") next = { ...widget, status: "cancelled" }
    else if (op === "undo" && widget.status === "done") next = await undo(viewer, widget)
    else return "invalid"
    await db.eviMessage.update({
      where: { id: message.id },
      data: { widgets: widgets.map((item): EviWidget => (item.id === widgetId ? next : item)) },
    })
    return next
  }
  return "missing"
}
