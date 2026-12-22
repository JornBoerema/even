import { useSyncExternalStore } from "react"
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query"
import { API_URL, ApiError, api, requestHeaders } from "./api"

export type ChatSummary = { id: string; title: string; updatedAt: string }
/** A mail Evi found or read; the answer points at it as [n]. */
export type ChatSource = { n: number; messageId: string; accountId: string; subject: string; from: string; date: string }
/** A mail Evi wrote for the person to send from the conversation (EviDraft in the API). */
export type ChatDraft = {
  id: string
  accountId: string
  from: string
  to: { name: string | null; email: string }[]
  cc: { name: string | null; email: string }[]
  subject: string
  body: string
  reply?: { messageId: string; providerMessageId: string; threadId: string }
  status: "draft" | "sent"
  sentAt?: string
}
export type ChatTaskItem = { id: string; title: string; completed: boolean; listId: string; listName: string }
export type ChatPerson = { name: string | null; email: string }
export type ChatAgendaEvent = {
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
/** What Evi made or found in an answer, shown as a card under it (EviWidget in the API). */
export type ChatWidget =
  | ChatActionWidget
  | ({ kind: "mail" } & ChatDraft)
  | { kind: "tasks"; id: string; mode: "added" | "found"; items: ChatTaskItem[]; removed?: boolean }
  | { kind: "note"; id: string; mode: "created" | "added" | "found"; noteId: string; title: string; markdown: string }
  | {
      kind: "event"
      id: string
      status: "draft" | "added"
      accountId: string
      calendarId: string
      calendarName: string
      title: string
      start: string
      end: string
      allDay: boolean
      timeZone: string
      location: string
      description: string
      attendees: ChatPerson[]
      eventId?: string
    }
  | { kind: "agenda"; id: string; from: string; to: string; timeZone: string; events: ChatAgendaEvent[] }
  | {
      kind: "change"
      id: string
      action: "update" | "move" | "delete"
      status: "pending" | "done" | "undone" | "cancelled"
      timeZone: string
      before: ChatEventSnapshot
      after?: ChatEventSnapshot
      guests: boolean
      series?: boolean
      invitation?: boolean
    }
/** An event as it was or became after Evi changed it (EviEventSnapshot in the API). */
export type ChatEventSnapshot = {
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
  attendees: ChatPerson[]
}
/** Something Evi wants to do in a plugin; it waits for the person's press (EviActionWidget in the API). */
export type ChatActionWidget = {
  kind: "action"
  id: string
  plugin: "notion" | "linear"
  tool: string
  name: string
  summary: string
  args: Record<string, unknown>
  status: "pending" | "done" | "failed" | "cancelled"
  /** The service's answer; "reauth" when it no longer lets Evi in. */
  result?: string
  link?: string
}
export type WidgetOf<K extends ChatWidget["kind"]> = Extract<ChatWidget, { kind: K }>

export type ChatMessage = {
  id: string
  role: "user" | "assistant"
  content: string
  sources?: ChatSource[]
  widgets?: ChatWidget[]
  createdAt: string
}
export type ChatData = { chat: { id: string; title: string }; messages: ChatMessage[] }

const chatsKey = ["evi", "chats"] as const
const chatKey = (id: string) => ["evi", "chat", id] as const

export function useChats() {
  return useQuery({
    queryKey: chatsKey,
    queryFn: () => api<{ chats: ChatSummary[] }>("/api/evi/chats").then((body) => body.chats),
  })
}

export function useChat(id: string | null) {
  return useQuery({
    queryKey: chatKey(id ?? ""),
    queryFn: () => api<ChatData>(`/api/evi/chats/${id}`),
    enabled: Boolean(id),
    // A conversation only changes here: what is in the cache is what there is.
    staleTime: Infinity,
    retry: (count, error) => !(error instanceof ApiError && error.status === 404) && count < 1,
  })
}

export function useRenameChat() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, title }: { id: string; title: string }) =>
      api(`/api/evi/chats/${id}`, { method: "PATCH", body: JSON.stringify({ title }) }),
    onMutate: ({ id, title }) => {
      client.setQueryData<ChatSummary[]>(chatsKey, (chats) => chats?.map((chat) => (chat.id === id ? { ...chat, title } : chat)))
    },
    onSettled: () => client.invalidateQueries({ queryKey: chatsKey }),
  })
}

export function useDeleteChat() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api(`/api/evi/chats/${id}`, { method: "DELETE" }),
    onMutate: (id) => {
      stopReply(id)
      client.setQueryData<ChatSummary[]>(chatsKey, (chats) => chats?.filter((chat) => chat.id !== id))
    },
    onSettled: () => client.invalidateQueries({ queryKey: chatsKey }),
  })
}

/* ---------- Answers as they are written ----------
 * Kept outside React, per conversation: an answer keeps coming in while another
 * conversation is open, and is there when you come back. */

export type Reply = {
  /** Waiting on the first word, writing, or ended without a whole answer. */
  status: "waiting" | "writing" | "failed" | "stopped"
  text: string
  /** What Evi is looking up before it answers. */
  activity?: { kind: ActivityKind; query?: string }
  sources?: ChatSource[]
  widgets?: ChatWidget[]
  error?: string
}

export type ActivityKind =
  | "searching"
  | "reading"
  | "writing"
  | "tasks"
  | "addingTasks"
  | "notes"
  | "writingNote"
  | "calendar"
  | "planning"
  | "changingEvent"
  | "plugin"

/** One line of the answer stream. */
type ReplyEvent =
  | { type: "text"; text: string }
  | { type: "discard" }
  | { type: "status"; status: ActivityKind; query?: string }
  | { type: "widget"; widget: ChatWidget }
  | { type: "sources"; sources: ChatSource[] }

/**
 * The answer with the mails it points at numbered 1, 2, 3 in the order they are
 * first cited, and those mails alone (as the server keeps it).
 */
export function renumberSources(text: string, sources: ChatSource[] | undefined) {
  if (!sources?.length) return { text, sources: [] as ChatSource[] }
  const known = new Map(sources.map((source) => [source.n, source]))
  const order = new Map<number, number>()
  for (const match of text.matchAll(/\[(\d{1,2})\]/g)) {
    const n = Number(match[1])
    if (known.has(n) && !order.has(n)) order.set(n, order.size + 1)
  }
  return {
    text: text.replace(/\[(\d{1,2})\](?!\()/g, (match, n: string) => {
      const next = order.get(Number(n))
      return next ? `[${next}]` : match
    }),
    sources: [...order].map(([n, next]) => ({ ...known.get(n)!, n: next })),
  }
}

const replies = new Map<string, Reply>()
const controllers = new Map<string, AbortController>()
const listeners = new Set<() => void>()

function setReply(id: string, reply: Reply | null) {
  if (reply) replies.set(id, reply)
  else replies.delete(id)
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The answer being written in a conversation, if any. */
export function useReply(id: string | null) {
  return useSyncExternalStore(subscribe, () => (id ? (replies.get(id) ?? null) : null))
}

export function stopReply(id: string) {
  controllers.get(id)?.abort()
}

const now = () => new Date().toISOString()

function appendMessage(client: QueryClient, id: string, message: ChatMessage) {
  client.setQueryData<ChatData>(chatKey(id), (data) =>
    data ? { ...data, messages: [...data.messages, message] } : { chat: { id, title: "" }, messages: [message] }
  )
}

/** The conversation moves to the top of the list, new ones appear there at once. */
function touchChat(client: QueryClient, id: string, title: string) {
  client.setQueryData<ChatSummary[]>(chatsKey, (chats = []) => {
    const existing = chats.find((chat) => chat.id === id)
    return [{ id, title: existing?.title ?? title, updatedAt: now() }, ...chats.filter((chat) => chat.id !== id)]
  })
}

const provisionalTitle = (text: string) => {
  const line = text.replace(/\s+/g, " ").trim()
  return line.length > 60 ? `${line.slice(0, 57).trim()}…` : line
}

/**
 * Sends a question (or, without `content`, asks again for the last one) and
 * reads the answer as it is written. The conversation is made on its first message.
 */
export async function sendMessage(client: QueryClient, id: string, content?: string) {
  if (controllers.has(id)) return
  const controller = new AbortController()
  controllers.set(id, controller)
  if (content) {
    appendMessage(client, id, { id: crypto.randomUUID(), role: "user", content, createdAt: now() })
    touchChat(client, id, provisionalTitle(content))
  }
  setReply(id, { status: "waiting", text: "" })
  let text = ""
  let sources: ChatSource[] | undefined
  let activity: Reply["activity"]
  const widgets: ChatWidget[] = []
  const answer = (): ChatMessage => {
    const cited = renumberSources(text.trim(), sources)
    return {
      id: crypto.randomUUID(),
      role: "assistant",
      content: cited.text,
      ...(cited.sources.length ? { sources: cited.sources } : {}),
      ...(widgets.length ? { widgets: [...widgets] } : {}),
      createdAt: now(),
    }
  }
  try {
    const response = await fetch(`${API_URL}/api/evi/chats/${id}/reply`, {
      method: "POST",
      headers: requestHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ ...(content ? { content } : {}), ...whereAndWhen() }),
      credentials: "include",
      signal: controller.signal,
    })
    if (!response.ok || !response.body) {
      const body = (await response.json().catch(() => null)) as { error?: string } | null
      throw new ApiError(body?.error ?? response.statusText, response.status, body)
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ""
    const handle = (line: string) => {
      if (!line.trim()) return
      const event = JSON.parse(line) as ReplyEvent
      if (event.type === "text") {
        text += event.text
        activity = undefined
      } else if (event.type === "discard") text = ""
      else if (event.type === "status") activity = { kind: event.status, query: event.query }
      else if (event.type === "sources") sources = event.sources
      else if (event.type === "widget") {
        widgets.push(event.widget)
        activity = undefined
      }
    }
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += value
      const lines = buffer.split("\n")
      buffer = lines.pop() ?? ""
      for (const line of lines) handle(line)
      setReply(id, { status: text || widgets.length ? "writing" : "waiting", text, activity, sources, widgets: [...widgets] })
    }
    handle(buffer)
    if (!text.trim() && widgets.length === 0) throw new Error("empty")
    appendMessage(client, id, answer())
    setReply(id, null)
  } catch (error) {
    if (controller.signal.aborted) {
      // What was written so far stays, here as on the server.
      if (text.trim() || widgets.length) {
        appendMessage(client, id, answer())
        setReply(id, null)
      } else setReply(id, { status: "stopped", text: "" })
    } else {
      const message = error instanceof ApiError ? error.message : undefined
      if (text.trim() || widgets.length) appendMessage(client, id, answer())
      setReply(id, { status: "failed", text: "", error: message })
    }
  } finally {
    controllers.delete(id)
    void client.invalidateQueries({ queryKey: chatsKey })
    void client.invalidateQueries({ queryKey: ["evi", "usage"] })
  }
}

/** Forgets an ended answer's note (failed, stopped), once something new happens. */
export const clearReply = (id: string) => {
  if (!controllers.has(id)) setReply(id, null)
}

/**
 * What the person did with a card (a mail sent, a task ticked, an event added):
 * shown here at once, and kept on the server so it shows so next time.
 */
export function updateWidget<W extends ChatWidget>(
  client: QueryClient,
  chatId: string,
  widget: W,
  patch: Partial<W>,
  local: Partial<W> = {}
) {
  client.setQueryData<ChatData>(chatKey(chatId), (data) =>
    data
      ? {
          ...data,
          messages: data.messages.map((message) =>
            message.widgets?.some((item) => item.id === widget.id)
              ? {
                  ...message,
                  widgets: message.widgets.map((item) => (item.id === widget.id ? ({ ...item, ...patch, ...local } as ChatWidget) : item)),
                }
              : message
          ),
        }
      : data
  )
  return api(`/api/evi/chats/${chatId}/widgets/${widget.id}`, { method: "POST", body: JSON.stringify(patch) })
}

/**
 * A change Evi made to an event, confirmed, cancelled or taken back from its
 * card. The server does it and answers the card as it stands now.
 */
/** Does or drops what Evi proposed in a plugin, and shows the card as it is now. */
export async function applyAction(client: QueryClient, chatId: string, widget: ChatActionWidget, op: "confirm" | "cancel") {
  const { widget: next } = await api<{ widget: ChatActionWidget }>(`/api/evi/chats/${chatId}/actions/${widget.id}`, {
    method: "POST",
    body: JSON.stringify({ op }),
  })
  client.setQueryData<ChatData>(chatKey(chatId), (data) =>
    data
      ? {
          ...data,
          messages: data.messages.map((message) =>
            message.widgets?.some((item) => item.id === widget.id)
              ? { ...message, widgets: message.widgets.map((item) => (item.id === widget.id ? next : item)) }
              : message
          ),
        }
      : data
  )
  return next
}

export async function applyChange(client: QueryClient, chatId: string, widget: WidgetOf<"change">, op: "confirm" | "cancel" | "undo") {
  const { widget: next } = await api<{ widget: WidgetOf<"change"> }>(`/api/evi/chats/${chatId}/changes/${widget.id}`, {
    method: "POST",
    body: JSON.stringify({ op }),
  })
  client.setQueryData<ChatData>(chatKey(chatId), (data) =>
    data
      ? {
          ...data,
          messages: data.messages.map((message) =>
            message.widgets?.some((item) => item.id === widget.id)
              ? { ...message, widgets: message.widgets.map((item) => (item.id === widget.id ? next : item)) }
              : message
          ),
        }
      : data
  )
  // Even plannen shows the calendar as it is now.
  void client.invalidateQueries({ queryKey: ["plan"] })
  return next
}

/**
 * The person's time zone, which calendars Even plannen shows on this device and
 * which one new events go in (kept there under these keys), so Evi works with
 * the calendars as they see them.
 */
function whereAndWhen() {
  let shownCalendars: Record<string, boolean> | undefined
  let defaultCalendar: string | undefined
  try {
    const stored = JSON.parse(localStorage.getItem("even.plan.shown") ?? "null") as unknown
    if (stored && typeof stored === "object") shownCalendars = stored as Record<string, boolean>
    defaultCalendar = localStorage.getItem("even.plan.default") ?? undefined
  } catch {
    // Evi uses each calendar's own default.
  }
  return {
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...(shownCalendars ? { shownCalendars } : {}),
    ...(defaultCalendar ? { defaultCalendar } : {}),
  }
}
