import { idempotencyKeys, tasks } from "@trigger.dev/sdk"
import { getDb } from "@even/db"
import type { todoReminder } from "../../trigger/todo-jobs"
import { pushToUser } from "../mail/push-server"
import { notifyWorkspaceUsers } from "../lib/realtime"
import { TODO_ON } from "../lib/switches"

// A reminder rings at its moment: a delayed Trigger.dev run knocks on the API
// (trigger/todo-jobs.ts), which sends it to the phone through Apple and pings
// the open apps. The web and desktop apps also keep their own timer for the
// reminders coming up (`listReminders`), so they ring without the phone too.

/** Runs may knock a little early; this much counts as on time. */
const EARLY_MS = 60_000
/** The apps learn about reminders this far ahead. */
const AHEAD_MS = 36 * 60 * 60 * 1000
/** A reminder this late still rings when an app opens; older ones have passed. */
const LATE_MS = 10 * 60 * 1000

/** Asks Trigger.dev to knock at `at`. Without its key (development) only the open apps ring. */
export async function scheduleReminder(id: string, at: Date) {
  if (!process.env.TRIGGER_SECRET_KEY || at.getTime() < Date.now() - EARLY_MS) return
  try {
    const idempotencyKey = await idempotencyKeys.create(`reminder:${id}:${at.toISOString()}`, { scope: "global" })
    await tasks.trigger<typeof todoReminder>("todo-reminder", { id }, {
      delay: at,
      idempotencyKey,
      tags: ["todo-reminder"],
      // Next to the API (Vercel fra1) and the database, not in the US default.
      region: "eu-central-1",
    })
  } catch (error) {
    // The open apps still ring; setting the reminder shouldn't fail for this.
    console.error("Scheduling a reminder failed", error)
  }
}

const WORDS = {
  en: { reminder: "Reminder" },
  nl: { reminder: "Herinnering" },
}

/**
 * Rings a reminder that is due, once. A reminder moved, cleared or done since
 * the run was planned makes this a no-op: the run for its new moment does it.
 */
export async function runReminder(id: string) {
  // Not marked as rung: nobody heard it.
  if (!TODO_ON) return false
  const db = getDb()
  const todo = await db.todo.findUnique({
    where: { id },
    select: {
      title: true,
      completed: true,
      remindAt: true,
      remindUserId: true,
      remindedAt: true,
      list: { select: { name: true, workspaceId: true } },
    },
  })
  if (!todo?.remindAt || !todo.remindUserId || todo.remindedAt || todo.completed) return false
  if (todo.remindAt.getTime() > Date.now() + EARLY_MS) return false
  // Left the organization since: no longer theirs to be reminded of.
  const member = await db.member.count({ where: { organizationId: todo.list.workspaceId, userId: todo.remindUserId } })
  const claimed = await db.todo.updateMany({ where: { id, remindedAt: null }, data: { remindedAt: new Date() } })
  if (!member || !claimed.count) return false
  await pushToUser(todo.remindUserId, (language) => [
    {
      title: todo.title.slice(0, 200),
      body: `${WORDS[language === "nl" ? "nl" : "en"].reminder} · ${todo.list.name}`,
      stack: "todo",
    },
  ])
  await notifyWorkspaceUsers([todo.remindUserId]).catch(() => undefined)
  return true
}

export type UpcomingReminder = { id: string; title: string; listId: string; listName: string; workspaceId: string; remindAt: string }

/** A user's reminders from a little ago to a day and a half ahead, in every organization, for the apps' own timers. */
export async function listReminders(userId: string): Promise<UpcomingReminder[]> {
  const now = Date.now()
  const rows = await getDb().todo.findMany({
    where: {
      remindUserId: userId,
      completed: false,
      remindAt: { gte: new Date(now - LATE_MS), lte: new Date(now + AHEAD_MS) },
      list: { workspace: { members: { some: { userId } } } },
    },
    orderBy: { remindAt: "asc" },
    take: 200,
    select: { id: true, title: true, listId: true, remindAt: true, list: { select: { name: true, workspaceId: true } } },
  })
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    listId: row.listId,
    listName: row.list.name,
    workspaceId: row.list.workspaceId,
    remindAt: row.remindAt!.toISOString(),
  }))
}
