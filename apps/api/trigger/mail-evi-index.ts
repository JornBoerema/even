import { logger, task, wait } from "@trigger.dev/sdk"

/** A mailbox whose mail Evi may read, with messages not yet read. */
export type MailEviIndex = { accountId: string }

type Round = { done: boolean; rateLimited: boolean; indexed: number }

/** A year of mail at 60 messages a round, with room to spare. */
const MAX_ROUNDS = 1000

/**
 * Reads a mailbox's mail for Evi, round after round, newest first: the past
 * year once it is allowed, then whatever comes in. Like mail-backfill it only
 * knocks; the API reads, embeds and stores.
 */
export const mailEviIndex = task({
  id: "mail-evi-index",
  maxDuration: 3600,
  // One run per mailbox at a time (concurrencyKey), five mailboxes together.
  concurrency: { perKey: 1, total: 5 },
  retry: { maxAttempts: 4, factor: 3, minTimeoutInMs: 10_000, maxTimeoutInMs: 10 * 60_000, randomize: true },
  run: async ({ accountId }: MailEviIndex) => {
    const apiUrl = process.env.EVEN_API_URL
    const secret = process.env.MAIL_JOBS_SECRET
    if (!apiUrl || !secret) throw new Error("Configure EVEN_API_URL and MAIL_JOBS_SECRET")
    let indexed = 0
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const response = await fetch(`${apiUrl.replace(/\/$/, "")}/api/mail/jobs/evi-index`, {
        method: "POST",
        headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
        body: JSON.stringify({ accountId }),
        signal: AbortSignal.timeout(90_000),
      })
      // Gone, or its access lost: nothing to read.
      if (response.status === 404 || response.status === 409) return { stopped: response.status, indexed }
      const result = (await response.json().catch(() => null)) as Round | null
      if (!response.ok || !result) throw new Error(`The API answered ${response.status}`)
      indexed += result.indexed
      if (result.done) {
        logger.info("Evi read the mailbox", { accountId, rounds: round + 1, indexed })
        return { done: true, indexed }
      }
      if (result.rateLimited) await wait.for({ seconds: 30 })
    }
    return { done: false, indexed }
  },
})
