import { useSyncExternalStore } from "react"
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query"
import { API_URL, ApiError, api, requestHeaders } from "./api"

export type ChatSummary = { id: string; title: string; updatedAt: string }
export type ChatMessage = { id: string; role: "user" | "assistant"; content: string; createdAt: string }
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
  error?: string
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
  try {
    const response = await fetch(`${API_URL}/api/evi/chats/${id}/reply`, {
      method: "POST",
      headers: requestHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(content ? { content } : {}),
      credentials: "include",
      signal: controller.signal,
    })
    if (!response.ok || !response.body) {
      const body = (await response.json().catch(() => null)) as { error?: string } | null
      throw new ApiError(body?.error ?? response.statusText, response.status, body)
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      text += value
      setReply(id, { status: "writing", text })
    }
    if (!text.trim()) throw new Error("empty")
    appendMessage(client, id, { id: crypto.randomUUID(), role: "assistant", content: text.trim(), createdAt: now() })
    setReply(id, null)
  } catch (error) {
    if (controller.signal.aborted) {
      // What was written so far stays, here as on the server.
      if (text.trim()) {
        appendMessage(client, id, { id: crypto.randomUUID(), role: "assistant", content: text.trim(), createdAt: now() })
        setReply(id, null)
      } else setReply(id, { status: "stopped", text: "" })
    } else {
      const message = error instanceof ApiError ? error.message : undefined
      if (text.trim()) appendMessage(client, id, { id: crypto.randomUUID(), role: "assistant", content: text.trim(), createdAt: now() })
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
