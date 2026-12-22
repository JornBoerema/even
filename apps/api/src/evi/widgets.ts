import { getDb } from "@even/db"
import type { CalendarPerson } from "@even/mail-core/calendar-types"
import { z } from "zod"
import type { EviDraft } from "./mail-drafts"

/**
 * What Evi made or found in an answer, shown as a card under it: a mail to send,
 * tasks it added or found, a note, an event to add, a stretch of the agenda.
 * Kept with the answer (evi_messages.widgets), in the order they were made.
 */
export type EviWidget =
  | EviMailWidget
  | EviTasksWidget
  | EviNoteWidget
  | EviEventWidget
  | EviAgendaWidget
  | EviChangeWidget
  | EviActionWidget

export type EviMailWidget = { kind: "mail" } & EviDraft

export type EviTaskItem = { id: string; title: string; completed: boolean; listId: string; listName: string }
/** Tasks Evi added (with a way to take them back), or found and shows to tick off. */
export type EviTasksWidget = {
  kind: "tasks"
  id: string
  mode: "added" | "found"
  items: EviTaskItem[]
  /** Added tasks taken back from the card. */
  removed?: boolean
}

/** A note Evi wrote, added to, or points at. */
export type EviNoteWidget = {
  kind: "note"
  id: string
  mode: "created" | "added" | "found"
  noteId: string
  title: string
  /** What the card shows: the note's start, or what was added to it. */
  markdown: string
}

/** An event Evi proposes; added to the calendar from the card, never by Evi itself. */
export type EviEventWidget = {
  kind: "event"
  id: string
  status: "draft" | "added"
  accountId: string
  calendarId: string
  calendarName: string
  title: string
  /** As in CalendarEventInput: local wall time "2026-11-16T09:30", or a date when all day (end exclusive). */
  start: string
  end: string
  allDay: boolean
  timeZone: string
  location: string
  description: string
  attendees: CalendarPerson[]
  /** The provider's id, once added. */
  eventId?: string
}

export type EviAgendaEvent = {
  id: string
  accountId: string
  calendarId: string
  title: string
  start: string
  end: string
  allDay: boolean
  location: string | null
  color: string | null
}
/** A stretch of the agenda, as it was when Evi read it. */
export type EviAgendaWidget = {
  kind: "agenda"
  id: string
  /** Dates in the person's time zone, `to` included. */
  from: string
  to: string
  timeZone: string
  events: EviAgendaEvent[]
}

/** An event as it was or became, enough to put it back. Times as in CalendarEventInput. */
export type EviEventSnapshot = {
  accountId: string
  calendarId: string
  calendarName: string
  eventId: string
  title: string
  start: string
  end: string
  allDay: boolean
  location: string
  description: string
  attendees: CalendarPerson[]
}

/**
 * An event Evi changed, moved to another calendar or deleted. Done at once and
 * taken back from the card, unless other people are invited: they would be
 * mailed, so then the card asks first ("pending").
 */
export type EviChangeWidget = {
  kind: "change"
  id: string
  action: "update" | "move" | "delete"
  status: "pending" | "done" | "undone" | "cancelled"
  timeZone: string
  before: EviEventSnapshot
  /** The event after an update or move. */
  after?: EviEventSnapshot
  /** Other people are invited, so they hear of it. */
  guests: boolean
  /** A delete of every occurrence of a series: can't be put back. */
  series?: boolean
  /** Someone else's invitation, deleted: can't be put back either. */
  invitation?: boolean
}

/**
 * Something Evi wants to do in a plugin (an issue in Linear, a page in Notion).
 * It waits for the person's press: a service can't be asked to take it back.
 */
/** A value as JSON has it: what a tool's arguments are made of. */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }

export type EviActionWidget = {
  kind: "action"
  id: string
  plugin: "notion" | "linear"
  /** The service's own name for the tool, and the name the model called it by. */
  tool: string
  name: string
  /** What it will do, in a sentence from Evi. */
  summary: string
  args: { [key: string]: JsonValue }
  status: "pending" | "done" | "failed" | "cancelled"
  /** The start of the service's answer, once done or failed. */
  result?: string
  /** Where what was made can be opened. */
  link?: string
}

/** Widgets kept before there were kinds other than mail have no kind. */
export function readWidgets(stored: unknown): EviWidget[] {
  if (!Array.isArray(stored)) return []
  return stored.map((item) => ("kind" in item ? item : { ...item, kind: "mail" }) as EviWidget)
}

const person = z.object({ name: z.string().max(200).nullable(), email: z.email().max(320) })
const wall = z.string().regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/)

/** What the card may change about each kind: that a mail went out, a task was ticked, an event was added. */
const patches = {
  mail: z.object({
    status: z.literal("sent"),
    accountId: z.string().min(1).max(200),
    from: z.string().max(320),
    to: z.array(person).max(100),
    cc: z.array(person).max(100),
    subject: z.string().max(900),
    body: z.string().max(100_000),
  }),
  tasks: z.object({
    items: z.array(z.object({ id: z.uuid(), title: z.string().max(1000), completed: z.boolean() })).max(200).optional(),
    removed: z.boolean().optional(),
  }),
  event: z.object({
    status: z.literal("added"),
    eventId: z.string().min(1).max(2000),
    accountId: z.string().min(1).max(200),
    calendarId: z.string().min(1).max(2000),
    calendarName: z.string().max(300),
    title: z.string().max(1000),
    start: wall,
    end: wall,
    allDay: z.boolean(),
    location: z.string().max(1000),
    description: z.string().max(20_000),
  }),
} as const

/**
 * Keeps what the person did with a card, so it shows that way when the
 * conversation is opened again. Only the fields a card may change are taken.
 */
export async function updateWidget(userId: string, chatId: string, widgetId: string, raw: unknown) {
  const db = getDb()
  const chat = await db.eviChat.findUnique({ where: { id: chatId }, select: { userId: true } })
  if (!chat || chat.userId !== userId) return "missing" as const
  const messages = await db.eviMessage.findMany({ where: { chatId, role: "assistant" }, select: { id: true, widgets: true } })
  for (const message of messages) {
    const widgets = readWidgets(message.widgets)
    const widget = widgets.find((item) => item.id === widgetId)
    if (!widget) continue
    const schema = patches[widget.kind as keyof typeof patches]
    const parsed = schema?.safeParse(raw)
    if (!parsed?.success) return "invalid" as const
    const patch = parsed.data as Record<string, unknown>
    const next = widgets.map((item): EviWidget => {
      if (item.id !== widgetId) return item
      if (item.kind === "mail") return { ...item, ...patch, sentAt: new Date().toISOString() } as EviWidget
      if (item.kind === "tasks") {
        const changed = new Map(((patch.items ?? []) as { id: string; title: string; completed: boolean }[]).map((task) => [task.id, task]))
        return {
          ...item,
          items: item.items.map((task) => {
            const update = changed.get(task.id)
            return update ? { ...task, title: update.title, completed: update.completed } : task
          }),
          ...(patch.removed !== undefined ? { removed: patch.removed as boolean } : {}),
        }
      }
      return { ...item, ...patch } as EviWidget
    })
    await db.eviMessage.update({ where: { id: message.id }, data: { widgets: next } })
    return "ok" as const
  }
  return "missing" as const
}

/** How the model reads a widget back in a later turn. */
export function describeWidget(widget: EviWidget) {
  const attr = (value: string) => value.replace(/"/g, "'")
  switch (widget.kind) {
    case "mail":
      return `<drafted_mail status="${widget.status}" from="${widget.from}" to="${widget.to.map((to) => to.email).join(", ")}" subject="${attr(widget.subject)}">\n${widget.body}\n</drafted_mail>`
    case "tasks":
      return `<tasks shown="${widget.mode}"${widget.removed ? ' removed="true"' : ""}>\n${widget.items
        .map((task) => `- [${task.completed ? "x" : " "}] ${task.title} (list: ${task.listName}, id: ${task.id})`)
        .join("\n")}\n</tasks>`
    case "note":
      return `<note shown="${widget.mode}" title="${attr(widget.title)}" id="${widget.noteId}" />`
    case "event":
      return `<event status="${widget.status === "added" ? "added to the calendar" : "proposed, not added"}" title="${attr(widget.title)}" start="${widget.start}" end="${widget.end}" calendar="${attr(widget.calendarName)}" />`
    case "change": {
      const state = { pending: "waiting for the user to confirm", done: "done", undone: "undone by the user", cancelled: "cancelled by the user" }[widget.status]
      const target = widget.after ?? widget.before
      return `<event_${widget.action} status="${state}" title="${attr(target.title)}" start="${target.start}" end="${target.end}" calendar="${attr(target.calendarName)}"${widget.action === "move" ? ` from_calendar="${attr(widget.before.calendarName)}"` : ""} />`
    }
    case "agenda":
      return `<agenda_shown from="${widget.from}" to="${widget.to}" events="${widget.events.length}" />`
    case "action": {
      const state = { pending: "waiting for the user to confirm", done: "done", failed: "failed", cancelled: "cancelled by the user" }[widget.status]
      return `<${widget.plugin}_action status="${state}" summary="${attr(widget.summary)}"${widget.link ? ` link="${widget.link}"` : ""}>${widget.result ? `\n${widget.result.slice(0, 2000)}\n` : ""}</${widget.plugin}_action>`
    }
  }
}

/**
 * The tool call that made a card, as near as the card tells: an earlier answer
 * is read back as that call and its result, so the model sees it really did it
 * and doesn't take the cards for something it made up.
 */
export function pastCall(widget: EviWidget): { name: string; args: Record<string, unknown> } {
  const day = (wall: string) => wall.slice(0, 10)
  const time = (wall: string) => wall.slice(11, 16) || undefined
  switch (widget.kind) {
    case "mail":
      return { name: "draft_mail", args: { to: widget.to.map((to) => to.email), subject: widget.subject, body: widget.body } }
    case "tasks":
      return widget.mode === "added"
        ? { name: "add_tasks", args: { titles: widget.items.map((task) => task.title), list: widget.items[0]?.listName } }
        : { name: "find_tasks", args: { show: true } }
    case "note":
      return widget.mode === "found"
        ? { name: "find_notes", args: { query: widget.title, show: true } }
        : { name: "write_note", args: { title: widget.title, markdown: widget.markdown } }
    case "event":
      return {
        name: "draft_event",
        args: { title: widget.title, start: widget.start, end: widget.end, location: widget.location || undefined, calendar: widget.calendarName },
      }
    case "change": {
      const find = { date: day(widget.before.start), find: widget.before.title, time: time(widget.before.start), in_calendar: widget.before.calendarName }
      if (widget.action === "delete") return { name: "delete_event", args: { ...find, ...(widget.series ? { series: true } : {}) } }
      const after = widget.after ?? widget.before
      return {
        name: "change_event",
        args: {
          ...find,
          ...(after.title !== widget.before.title ? { title: after.title } : {}),
          ...(after.start !== widget.before.start ? { start: after.start, end: after.end } : {}),
          ...(widget.action === "move" ? { to_calendar: after.calendarName } : {}),
        },
      }
    }
    case "agenda":
      return { name: "list_events", args: { from: widget.from, to: widget.to, show: true } }
    case "action":
      return { name: widget.name, args: { ...widget.args, evi_summary: widget.summary } }
  }
}
