import { useState, type ReactNode } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import {
  ArrowUpRight01Icon,
  Calendar03Icon,
  CalendarAdd01Icon,
  CalendarRemove01Icon,
  CheckListIcon,
  Location01Icon,
  Note01Icon,
  Notion01Icon,
  Plug01Icon,
  Tick02Icon,
  Undo02Icon,
  UserMultipleIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useAppSwitcher } from "@even/ui/components/app-switcher"
import { NOTES_ON, TODO_ON } from "@even/ui/lib/switches"
import { Button } from "@even/ui/components/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@even/ui/components/tooltip"
import { cn } from "@even/ui/lib/utils"
import { useI18n } from "@/i18n"
import { api, errorText } from "@/lib/api"
import { applyAction, applyChange, updateWidget, type ChatActionWidget, type ChatAgendaEvent, type ChatTaskItem, type ChatWidget, type WidgetOf } from "@/lib/chats"
import { DraftCard } from "./draft-card"
import { Markdown } from "./markdown"

/** A card for what Evi made or found, by its kind. */
export function Widget({ chatId, widget }: { chatId: string; widget: ChatWidget }) {
  switch (widget.kind) {
    case "mail":
      return <DraftCard chatId={chatId} draft={widget} />
    case "tasks":
      return <TasksCard chatId={chatId} widget={widget} />
    case "note":
      return <NoteCard widget={widget} />
    case "event":
      return <EventCard chatId={chatId} widget={widget} />
    case "agenda":
      return <AgendaCard widget={widget} />
    case "change":
      return <ChangeCard chatId={chatId} widget={widget} />
    case "action":
      return <ActionCard chatId={chatId} widget={widget} />
  }
}

/**
 * What the card is and where it stands, with its small actions (open, undo) on
 * the right. A foot is only for the one thing to press, like adding an event.
 */
function Head({
  icon,
  title,
  status,
  done,
  children,
}: {
  icon: typeof Note01Icon
  title: ReactNode
  status?: ReactNode
  done?: boolean
  children?: ReactNode
}) {
  return (
    <header className="evi-widget-head">
      <span className="evi-widget-icon">
        <HugeiconsIcon icon={done ? Tick02Icon : icon} strokeWidth={2} aria-hidden="true" />
      </span>
      <div className="evi-widget-title">
        <strong>{title}</strong>
        {status && <span>{status}</span>}
      </div>
      {children && <div className="evi-widget-actions">{children}</div>}
    </header>
  )
}

function OpenButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" className="evi-action" aria-label={label} onClick={onClick}>
          <HugeiconsIcon icon={ArrowUpRight01Icon} strokeWidth={2} aria-hidden="true" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  )
}

const command = (body: Record<string, unknown>) => api("/api/workspace", { method: "POST", body: JSON.stringify(body) })

/* ---------- Tasks: added by Evi, or found to tick off ---------- */

function TasksCard({ chatId, widget }: { chatId: string; widget: WidgetOf<"tasks"> }) {
  const { t } = useI18n()
  const client = useQueryClient()
  const openApp = useAppSwitcher()?.open
  const [busy, setBusy] = useState(false)
  const lists = new Set(widget.items.map((item) => item.listId))
  const listName = lists.size === 1 ? widget.items[0]?.listName : null
  const open = widget.items.filter((item) => !item.completed).length

  async function toggle(item: ChatTaskItem) {
    const completed = !item.completed
    const items = widget.items.map((task) => (task.id === item.id ? { ...task, completed } : task))
    void updateWidget(client, chatId, widget, { items } as Partial<WidgetOf<"tasks">>).catch(() => {})
    try {
      await command({ type: "update-todo", id: item.id, completed })
    } catch (error) {
      toast.error(errorText(error))
      void updateWidget(client, chatId, widget, { items: widget.items } as Partial<WidgetOf<"tasks">>).catch(() => {})
    }
  }

  /** Takes back what Evi added: the tasks go, the card says so. */
  async function undo() {
    if (busy) return
    setBusy(true)
    try {
      for (const item of widget.items) await command({ type: "delete-todo", id: item.id }).catch(() => {})
      await updateWidget(client, chatId, widget, { removed: true })
      toast.success(t.widgets.tasksRemovedToast)
    } catch (error) {
      toast.error(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  const added = widget.mode === "added"
  const title = widget.removed
    ? t.widgets.tasksRemoved
    : added
      ? t.widgets.tasksAdded(widget.items.length)
      : t.widgets.tasks
  const status = widget.removed ? null : listName ? (added ? t.widgets.inList(listName) : listName) : t.widgets.openCount(open)

  return (
    <section className={cn("evi-widget evi-tasks", widget.removed && "is-gone")} aria-label={t.widgets.tasks}>
      <Head icon={CheckListIcon} title={title} status={status}>
        {!widget.removed && added && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button type="button" className="evi-action" aria-label={t.widgets.undo} disabled={busy} onClick={() => void undo()}>
                <HugeiconsIcon icon={Undo02Icon} strokeWidth={2} aria-hidden="true" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{t.widgets.undo}</TooltipContent>
          </Tooltip>
        )}
        {TODO_ON && !widget.removed && openApp && widget.items[0] && (
          <OpenButton
            label={t.widgets.openTodo}
            onClick={() =>
              openApp("todo", `/?${new URLSearchParams({ list: widget.items[0]!.listId, todo: widget.items[0]!.id })}`)
            }
          />
        )}
      </Head>
      {!widget.removed && (
        <ul className="evi-widget-sheet evi-task-list">
          {widget.items.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                role="checkbox"
                aria-checked={item.completed}
                className="evi-task"
                onClick={() => void toggle(item)}
              >
                <span className="evi-task-box" aria-hidden="true">
                  {item.completed && <HugeiconsIcon icon={Tick02Icon} strokeWidth={3} />}
                </span>
                <span className="evi-task-title">{item.title}</span>
                {!listName && <span className="evi-task-list-name">{item.listName}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/* ---------- A note Evi wrote, added to or found ---------- */

function NoteCard({ widget }: { widget: WidgetOf<"note"> }) {
  const { t } = useI18n()
  const openApp = useAppSwitcher()?.open
  const status = widget.mode === "created" ? t.widgets.noteCreated : widget.mode === "added" ? t.widgets.noteAdded : t.widgets.note
  return (
    <section className="evi-widget evi-note" aria-label={t.widgets.note}>
      <Head icon={Note01Icon} title={widget.title} status={status}>
        {NOTES_ON && openApp && (
          <OpenButton label={t.widgets.openNote} onClick={() => openApp("notes", `/?${new URLSearchParams({ note: widget.noteId })}`)} />
        )}
      </Head>
      {widget.markdown && (
        <div className="evi-widget-sheet evi-note-body">
          <Markdown text={widget.markdown} />
        </div>
      )}
    </section>
  )
}

/* ---------- Time, as the cards show it ---------- */

/** A wall time ("2026-12-12T10:00") or date read as written, formatted without moving it. */
const wallDate = (wall: string) => new Date(`${wall.length === 10 ? `${wall}T12:00` : wall}:00Z`)

function useWhen() {
  const { t, locale } = useI18n()
  const day = (date: Date, timeZone: string) =>
    date.toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short", timeZone })
  const clock = (date: Date, timeZone: string) => date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", timeZone })
  return {
    day,
    clock,
    /** "vr 12 dec · 10:00 – 11:00", for an event as Evi proposed it. */
    proposed(start: string, end: string, allDay: boolean) {
      const from = wallDate(start)
      if (allDay) {
        const last = new Date(wallDate(end).getTime() - 86_400_000)
        const first = day(from, "UTC")
        const final = day(last, "UTC")
        return `${first === final ? first : `${first} – ${final}`} · ${t.widgets.allDay}`
      }
      const to = wallDate(end)
      const sameDay = day(from, "UTC") === day(to, "UTC")
      return `${day(from, "UTC")} · ${clock(from, "UTC")} – ${sameDay ? "" : `${day(to, "UTC")} `}${clock(to, "UTC")}`
    },
  }
}

/* ---------- An event Evi proposes, added from the card ---------- */

function EventCard({ chatId, widget }: { chatId: string; widget: WidgetOf<"event"> }) {
  const { t } = useI18n()
  const client = useQueryClient()
  const openApp = useAppSwitcher()?.open
  const when = useWhen()
  const [title, setTitle] = useState(widget.title)
  const [location, setLocation] = useState(widget.location)
  const [busy, setBusy] = useState(false)
  const added = widget.status === "added"

  async function add() {
    if (busy || !title.trim()) return
    setBusy(true)
    try {
      const { event } = await api<{ event: { id: string } }>("/api/plan/events", {
        method: "POST",
        body: JSON.stringify({
          target: { accountId: widget.accountId, calendarId: widget.calendarId },
          event: {
            title: title.trim(),
            start: widget.start,
            end: widget.end,
            allDay: widget.allDay,
            timeZone: widget.timeZone,
            location: location.trim(),
            description: widget.description,
            attendees: widget.attendees,
          },
        }),
      })
      await updateWidget(client, chatId, widget, {
        status: "added",
        eventId: event.id,
        accountId: widget.accountId,
        calendarId: widget.calendarId,
        calendarName: widget.calendarName,
        title: title.trim(),
        start: widget.start,
        end: widget.end,
        allDay: widget.allDay,
        location: location.trim(),
        description: widget.description,
      }).catch(() => {})
      toast.success(t.widgets.eventAddedToast)
    } catch (error) {
      toast.error(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  const open = () =>
    openApp?.(
      "plan",
      `/?${new URLSearchParams({
        date: widget.start.slice(0, 10),
        ...(widget.eventId ? { event: `${widget.accountId}:${widget.calendarId}:${widget.eventId}` } : {}),
      })}`
    )

  return (
    <section className={cn("evi-widget evi-event", added && "is-done")} aria-label={t.widgets.event}>
      <Head
        icon={CalendarAdd01Icon}
        done={added}
        title={added ? t.widgets.eventAdded : t.widgets.event}
        status={added ? widget.calendarName : t.widgets.eventNotAdded(widget.calendarName)}
      >
        {openApp && <OpenButton label={t.widgets.openPlan} onClick={open} />}
      </Head>
      <div className="evi-widget-sheet evi-event-body">
        <input
          className="evi-event-title"
          value={title}
          disabled={added}
          aria-label={t.widgets.eventTitle}
          onChange={(event) => setTitle(event.target.value)}
        />
        <p className="evi-event-when">{when.proposed(widget.start, widget.end, widget.allDay)}</p>
        {(location || !added) && (
          <label className="evi-event-line">
            <HugeiconsIcon icon={Location01Icon} strokeWidth={2} aria-hidden="true" />
            <input
              value={location}
              disabled={added}
              placeholder={t.widgets.addLocation}
              aria-label={t.widgets.location}
              onChange={(event) => setLocation(event.target.value)}
            />
          </label>
        )}
        {widget.attendees.length > 0 && (
          <p className="evi-event-line">
            <HugeiconsIcon icon={UserMultipleIcon} strokeWidth={2} aria-hidden="true" />
            <span>{widget.attendees.map((person) => person.name || person.email).join(", ")}</span>
          </p>
        )}
        {widget.description && <p className="evi-event-description">{widget.description}</p>}
      </div>
      {!added && (
        <footer className="evi-widget-foot">
          <Button size="sm" disabled={busy || !title.trim()} onClick={() => void add()}>
            <HugeiconsIcon icon={CalendarAdd01Icon} strokeWidth={2} aria-hidden="true" />
            {busy ? t.widgets.adding : t.widgets.addEvent}
          </Button>
        </footer>
      )}
    </section>
  )
}

/* ---------- An event Evi changed, moved or deleted ---------- */

function ChangeCard({ chatId, widget }: { chatId: string; widget: WidgetOf<"change"> }) {
  const { t } = useI18n()
  const client = useQueryClient()
  const openApp = useAppSwitcher()?.open
  const when = useWhen()
  const [busy, setBusy] = useState(false)
  const { action, status, before } = widget
  const after = widget.after ?? before
  const pending = status === "pending"
  const done = status === "done"
  // What the calendar holds now: the new event once done, the old one otherwise.
  const shown = done ? after : before
  const gone = (action === "delete" && done) || status === "cancelled"
  const canUndo = done && !widget.series && !widget.invitation

  async function run(op: "confirm" | "cancel" | "undo") {
    if (busy) return
    setBusy(true)
    try {
      await applyChange(client, chatId, widget, op)
      if (op === "undo") toast.success(t.widgets.undoneToast)
      else if (op === "confirm") toast.success(t.widgets.doneToast)
    } catch (error) {
      toast.error(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  const title = pending
    ? action === "delete"
      ? t.widgets.confirmDelete
      : action === "move"
        ? t.widgets.confirmMove(after.calendarName)
        : t.widgets.confirmChange
    : status === "undone"
      ? t.widgets.undone
      : status === "cancelled"
        ? t.widgets.cancelled
        : action === "delete"
          ? t.widgets.deleted
          : action === "move"
            ? t.widgets.moved(after.calendarName)
            : t.widgets.changed
  const subtitle = done && !canUndo ? `${shown.calendarName} · ${t.widgets.noUndo}` : shown.calendarName
  const timeChanged = action !== "delete" && (before.start !== after.start || before.end !== after.end || before.allDay !== after.allDay)
  const open = () =>
    openApp?.(
      "plan",
      `/?${new URLSearchParams({
        date: shown.start.slice(0, 10),
        ...(!gone ? { event: `${shown.accountId}:${shown.calendarId}:${shown.eventId}` } : {}),
      })}`
    )

  return (
    <section className={cn("evi-widget evi-event evi-change", done && "is-done", gone && "is-gone")} aria-label={t.widgets.event}>
      <Head icon={action === "delete" ? CalendarRemove01Icon : Calendar03Icon} done={done} title={title} status={subtitle}>
        {canUndo && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button type="button" className="evi-action" aria-label={t.widgets.undo} disabled={busy} onClick={() => void run("undo")}>
                <HugeiconsIcon icon={Undo02Icon} strokeWidth={2} aria-hidden="true" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{t.widgets.undo}</TooltipContent>
          </Tooltip>
        )}
        {openApp && <OpenButton label={t.widgets.openPlan} onClick={open} />}
      </Head>
      <div className="evi-widget-sheet evi-event-body">
        <p className={cn("evi-change-title", action === "delete" && done && "is-struck")}>{after.title || t.widgets.untitled}</p>
        {after.title !== before.title && <p className="evi-change-was">{before.title || t.widgets.untitled}</p>}
        <p className="evi-event-when">{when.proposed(after.start, after.end, after.allDay)}</p>
        {timeChanged && <p className="evi-change-was">{when.proposed(before.start, before.end, before.allDay)}</p>}
        {after.location && (
          <p className="evi-event-line">
            <HugeiconsIcon icon={Location01Icon} strokeWidth={2} aria-hidden="true" />
            <span>{after.location}</span>
          </p>
        )}
        {before.attendees.length > 0 && (
          <p className="evi-event-line">
            <HugeiconsIcon icon={UserMultipleIcon} strokeWidth={2} aria-hidden="true" />
            <span>{before.attendees.map((person) => person.name || person.email).join(", ")}</span>
          </p>
        )}
      </div>
      {pending && (
        <footer className="evi-widget-foot evi-change-foot">
          {widget.guests && <span className="evi-change-note">{t.widgets.guestsHear(before.attendees.length)}</span>}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run("cancel")}>
            {t.widgets.cancel}
          </Button>
          <Button size="sm" variant={action === "delete" ? "destructive" : "default"} disabled={busy} onClick={() => void run("confirm")}>
            {busy ? t.widgets.working : action === "delete" ? t.widgets.remove : action === "move" ? t.widgets.move : t.widgets.change}
          </Button>
        </footer>
      )}
    </section>
  )
}

/* ---------- Something to do in a plugin, on the person's press ---------- */

const PLUGIN_NAMES: Record<ChatActionWidget["plugin"], string> = { notion: "Notion", linear: "Linear" }
const PLUGIN_ICONS: Record<ChatActionWidget["plugin"], typeof Note01Icon> = { notion: Notion01Icon, linear: Plug01Icon }

/** A tool's argument as a line on the card: text as it is, anything else as compact JSON. */
const argText = (value: unknown) => {
  const text = typeof value === "string" ? value : JSON.stringify(value)
  return text.length > 400 ? `${text.slice(0, 400)}…` : text
}

function ActionCard({ chatId, widget }: { chatId: string; widget: ChatActionWidget }) {
  const { t } = useI18n()
  const client = useQueryClient()
  const [busy, setBusy] = useState(false)
  const name = PLUGIN_NAMES[widget.plugin]
  const pending = widget.status === "pending"
  const done = widget.status === "done"
  const args = Object.entries(widget.args).filter(([, value]) => value !== null && value !== undefined && value !== "")

  async function run(op: "confirm" | "cancel") {
    if (busy) return
    setBusy(true)
    try {
      const next = await applyAction(client, chatId, widget, op)
      if (next.status === "done") toast.success(t.widgets.actionDone(name))
      else if (next.status === "failed") toast.error(t.widgets.actionFailed(name))
    } catch (error) {
      toast.error(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  const title = pending
    ? t.widgets.actionPending(name)
    : done
      ? t.widgets.actionDone(name)
      : widget.status === "failed"
        ? t.widgets.actionFailed(name)
        : t.widgets.cancelled
  const failure =
    widget.status === "failed" ? (widget.result === "reauth" ? t.widgets.actionReauth(name) : widget.result?.slice(0, 300)) : null

  return (
    <section className={cn("evi-widget evi-action-card", done && "is-done", widget.status === "cancelled" && "is-gone")} aria-label={name}>
      <Head icon={PLUGIN_ICONS[widget.plugin]} done={done} title={title} status={pending ? t.widgets.actionNoUndo : undefined}>
        {widget.link && (
          <Tooltip>
            <TooltipTrigger asChild>
              <a className="evi-action" href={widget.link} target="_blank" rel="noreferrer" aria-label={t.widgets.actionOpen(name)}>
                <HugeiconsIcon icon={ArrowUpRight01Icon} strokeWidth={2} aria-hidden="true" />
              </a>
            </TooltipTrigger>
            <TooltipContent side="bottom">{t.widgets.actionOpen(name)}</TooltipContent>
          </Tooltip>
        )}
      </Head>
      <div className="evi-widget-sheet evi-action-body">
        <p className="evi-action-summary">{widget.summary}</p>
        {failure && <p className="evi-action-failure">{failure}</p>}
        {args.length > 0 && (
          <details className="evi-action-details">
            <summary>{t.widgets.actionDetails}</summary>
            <dl>
              {args.map(([key, value]) => (
                <div key={key}>
                  <dt>{key}</dt>
                  <dd>{argText(value)}</dd>
                </div>
              ))}
            </dl>
          </details>
        )}
      </div>
      {pending && (
        <footer className="evi-widget-foot evi-change-foot">
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run("cancel")}>
            {t.widgets.cancel}
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void run("confirm")}>
            {busy ? t.widgets.working : t.widgets.actionDo}
          </Button>
        </footer>
      )}
    </section>
  )
}

/* ---------- A stretch of the agenda ---------- */

/** The day an event falls on in the person's time zone, as YYYY-MM-DD. */
const dayOf = (event: ChatAgendaEvent, timeZone: string) =>
  event.allDay ? event.start : new Date(event.start).toLocaleDateString("en-CA", { timeZone })

function AgendaCard({ widget }: { widget: WidgetOf<"agenda"> }) {
  const { t } = useI18n()
  const openApp = useAppSwitcher()?.open
  const when = useWhen()
  const zone = widget.timeZone
  const days = new Map<string, ChatAgendaEvent[]>()
  for (const event of widget.events) {
    // Events running into the stretch from before count on its first day.
    const day = dayOf(event, zone) < widget.from ? widget.from : dayOf(event, zone)
    days.set(day, [...(days.get(day) ?? []), event])
  }
  const single = widget.from === widget.to
  const first = when.day(wallDate(widget.from), "UTC")
  const range = single ? first : `${first} – ${when.day(wallDate(widget.to), "UTC")}`
  const open = (date: string, event?: ChatAgendaEvent) =>
    openApp?.(
      "plan",
      `/?${new URLSearchParams({ date, ...(event ? { event: `${event.accountId}:${event.calendarId}:${event.id}` } : {}) })}`
    )

  return (
    <section className="evi-widget evi-agenda" aria-label={t.widgets.agenda}>
      <Head icon={Calendar03Icon} title={t.widgets.agenda} status={range}>
        {openApp && <OpenButton label={t.widgets.openPlan} onClick={() => open(widget.from)} />}
      </Head>
      <div className="evi-widget-sheet">
        {widget.events.length === 0 ? (
          <p className="evi-agenda-empty">{t.widgets.agendaEmpty}</p>
        ) : (
          [...days].map(([day, events]) => (
            <div key={day} className="evi-agenda-day">
              {!single && <p className="evi-agenda-date">{when.day(wallDate(day), "UTC")}</p>}
              <ul>
                {events.map((event) => (
                  <li key={`${event.accountId}:${event.calendarId}:${event.id}`}>
                    <button type="button" className="evi-agenda-event" onClick={() => open(day, event)} disabled={!openApp}>
                      <span className="evi-agenda-time">
                        {event.allDay ? t.widgets.allDay : when.clock(new Date(event.start), zone)}
                      </span>
                      <span
                        className="evi-agenda-dot"
                        style={event.color ? { background: event.color } : undefined}
                        aria-hidden="true"
                      />
                      <span className="evi-agenda-text">
                        <strong>{event.title || t.widgets.untitled}</strong>
                        {event.location && <span>{event.location}</span>}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
      </div>
    </section>
  )
}
