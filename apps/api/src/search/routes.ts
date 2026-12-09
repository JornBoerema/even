import { Hono } from "hono"
import { getDb } from "@even/db"
import { MAX_SEARCH_LENGTH, searchWords } from "@even/mail-core/types"
import {
  MAX_EVERYTHING_HITS,
  type EverythingSearch,
  type SearchNote,
} from "@even/mail-core/search-types"
import { msg } from "../i18n"
import { canUse } from "../lib/access"
import { activeOrganization } from "../lib/organization"
import { noStore, requireSession, type AppEnv } from "../lib/session"
import { quickSearch } from "../mail/threads-server"

/**
 * The shell's one search (⌘K): tasks, lists and boards, notes and synced mail of
 * the organization the shell shows. Only what Even stores, so it answers quickly.
 */
export const searchRoutes = new Hono<AppEnv>()

const contains = (word: string) => ({ contains: word, mode: "insensitive" as const })

/** A bit of the text around the first word found, on one line. */
function excerptOf(text: string, words: string[]) {
  const plain = text.replace(/[#>*_`[\]()|~-]+/g, " ").replace(/\s+/g, " ").trim()
  const lower = plain.toLocaleLowerCase()
  const at = Math.min(...words.map((word) => lower.indexOf(word)).filter((index) => index >= 0))
  if (!Number.isFinite(at)) return null
  const start = Math.max(0, at - 30)
  return `${start > 0 ? "…" : ""}${plain.slice(start, start + 120)}`
}

searchRoutes.get("/", requireSession, async (c) => {
  const query = c.req.query("q")?.trim() ?? ""
  if (!query || query.length > MAX_SEARCH_LENGTH) return c.json({ error: msg(c, "invalidRequest") }, 400)
  const words = searchWords(query)
  if (words.length === 0) return c.json({ tasks: [], lists: [], notes: [], mail: [] } satisfies EverythingSearch, 200, noStore)
  const user = c.get("session").user
  // The shell only names an organization the user is in.
  const workspaceId = await activeOrganization(c)
  const db = getDb()

  const [tasks, lists, notes, mail] = await Promise.all([
    db.todo.findMany({
      where: {
        list: { workspaceId, kind: { in: ["todo", "board"] } },
        AND: words.map((word) => ({ title: contains(word) })),
      },
      // Open tasks first, then the newest.
      orderBy: [{ completed: "asc" }, { createdAt: "desc" }],
      take: MAX_EVERYTHING_HITS,
      select: {
        id: true,
        title: true,
        completed: true,
        number: true,
        list: { select: { id: true, name: true, kind: true } },
      },
    }),
    db.list.findMany({
      where: { workspaceId, kind: { in: ["todo", "board"] }, AND: words.map((word) => ({ name: contains(word) })) },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
      take: MAX_EVERYTHING_HITS,
      select: { id: true, name: true, kind: true },
    }),
    db.list.findMany({
      where: {
        workspaceId,
        kind: "note",
        AND: words.map((word) => ({ OR: [{ name: contains(word) }, { noteContent: contains(word) }] })),
      },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
      take: MAX_EVERYTHING_HITS * 2,
      select: { id: true, name: true, noteContent: true },
    }),
    canUse(user, "mail", workspaceId).then((allowed) =>
      allowed ? quickSearch({ userId: user.id, organizationId: workspaceId }, query) : null
    ),
  ])

  // Notes whose title matches come before those that only mention it.
  const inTitle = (name: string) => words.every((word) => name.toLocaleLowerCase().includes(word))
  const foundNotes: SearchNote[] = notes
    .map((note) => ({
      id: note.id,
      name: note.name,
      excerpt: inTitle(note.name) ? null : excerptOf(note.noteContent, words),
    }))
    .sort((a, b) => Number(a.excerpt !== null) - Number(b.excerpt !== null))
    .slice(0, MAX_EVERYTHING_HITS)

  return c.json(
    {
      tasks: tasks.map((task) => ({
        id: task.id,
        title: task.title,
        completed: task.completed,
        number: task.number,
        listId: task.list.id,
        listName: task.list.name,
        listKind: task.list.kind === "board" ? "board" : "todo",
      })),
      lists: lists.map((list) => ({ id: list.id, name: list.name, kind: list.kind === "board" ? "board" : "todo" })),
      notes: foundNotes,
      mail,
    } satisfies EverythingSearch,
    200,
    noStore
  )
})
