import type { CalendarEvent } from "./calendar-types"
import type { MailSearchHit } from "./types"

/**
 * One search over every Even app (the shell's ⌘K), in the organization the shell
 * shows. What is stored in Even itself answers at once; the providers' mail
 * search and the calendars come in separate requests, as they take longer.
 */
export type EverythingSearch = {
  tasks: SearchTask[]
  lists: SearchList[]
  notes: SearchNote[]
  /** Synced mail; null when mail is not for this user here. */
  mail: MailSearchHit[] | null
}

export type SearchTask = {
  id: string
  title: string
  completed: boolean
  /** Board issues: #12. */
  number: number | null
  listId: string
  listName: string
  listKind: "todo" | "board"
}

export type SearchList = { id: string; name: string; kind: "todo" | "board" }

export type SearchNote = {
  id: string
  name: string
  /** The words around the match in the text, when the text matched. */
  excerpt: string | null
}

export type EventSearch = { events: CalendarEvent[] }

export const MAX_EVERYTHING_HITS = 8
