import { logger, task } from "@trigger.dev/sdk"

/**
 * Waits (as a delayed run) until a task's reminder is due, then asks the API to
 * ring it. Like the mail jobs it holds no data, only the shared secret that lets
 * it knock; the API checks the reminder is still due, so one moved or cleared
 * since makes this a no-op.
 */
export const todoReminder = task({
  id: "todo-reminder",
  retry: { maxAttempts: 4, factor: 2, minTimeoutInMs: 5_000, maxTimeoutInMs: 60_000, randomize: true },
  run: async (job: { id: string }) => {
    const apiUrl = process.env.EVEN_API_URL
    const secret = process.env.MAIL_JOBS_SECRET
    if (!apiUrl || !secret) throw new Error("Configure EVEN_API_URL and MAIL_JOBS_SECRET")
    const response = await fetch(`${apiUrl.replace(/\/$/, "")}/api/todo/jobs/reminder`, {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
      body: JSON.stringify(job),
      signal: AbortSignal.timeout(30_000),
    })
    const result = await response.json().catch(() => null)
    if (!response.ok) throw new Error(`The API answered ${response.status}: ${JSON.stringify(result)}`)
    logger.info("Reminder done", { job, result })
    return result
  },
})
