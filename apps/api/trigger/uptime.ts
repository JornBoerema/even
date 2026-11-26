import { sendEmail } from "@even/email"
import { logger, schedules, wait } from "@trigger.dev/sdk"
import pg from "pg"

/**
 * The uptime monitor behind status.jornboerema.nl. Every minute this knocks on
 * the website, the web app and the API, and mails UPTIME_ALERT_TO when a
 * monitor goes down (two failed checks in a row, so a single blip stays quiet)
 * and when it is back. It runs on Trigger.dev, not Vercel, so it keeps
 * watching when Vercel is the thing that is down.
 *
 * Neon sleeps after five idle minutes and bills every minute it is awake, so
 * a write every minute kept it awake around the clock. Instead one run lasts an
 * hour: it checks every minute, keeps the checks in memory between waits, and
 * writes them to `uptime_checks` in one go at the end of the hour. Only a
 * change (down or back) is written at once, to `uptime_incidents`. The status
 * page asks the services itself for how they are doing right now.
 */

type Monitor = { id: string; name: string; url: string; expect?: (body: string) => boolean }

/** Keep in step with MONITORS in apps/status/src/monitors.ts. */
const MONITORS: Monitor[] = [
  { id: "website", name: "Website", url: "https://www.jornboerema.nl/" },
  { id: "app", name: "Even web-app", url: "https://app.jornboerema.nl/login" },
  { id: "api", name: "API", url: "https://api.jornboerema.nl/health", expect: (body) => body.includes('"ok":true') },
]

const TIMEOUT_MS = 15_000
/** Checks are kept this long; the status page shows 90 days. */
const KEEP_DAYS = 100

type Result = { monitor: Monitor; ok: boolean; status: number | null; latencyMs: number | null; error: string | null }

async function probeOnce(monitor: Monitor): Promise<Result> {
  const started = performance.now()
  try {
    const response = await fetch(monitor.url, {
      headers: { "User-Agent": "EvenUptime/1 (+https://status.jornboerema.nl)", "Cache-Control": "no-cache" },
      redirect: "follow",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const body = await response.text()
    const latencyMs = Math.round(performance.now() - started)
    if (!response.ok) return { monitor, ok: false, status: response.status, latencyMs, error: `HTTP ${response.status}` }
    if (monitor.expect && !monitor.expect(body))
      return { monitor, ok: false, status: response.status, latencyMs, error: "Onverwacht antwoord" }
    return { monitor, ok: true, status: response.status, latencyMs, error: null }
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError"
    const message = timedOut ? `Geen antwoord binnen ${TIMEOUT_MS / 1000} s` : error instanceof Error ? error.message : String(error)
    return { monitor, ok: false, status: null, latencyMs: null, error: message.slice(0, 300) }
  }
}

/** A failed check is tried once more after a short wait, so a dropped packet isn't an outage. */
async function probe(monitor: Monitor): Promise<Result> {
  const first = await probeOnce(monitor)
  if (first.ok) return first
  await new Promise((resolve) => setTimeout(resolve, 3_000))
  return probeOnce(monitor)
}

function duration(ms: number) {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  return `${hours} u ${minutes % 60} min`
}

async function alert(subject: string, text: string) {
  const to = process.env.UPTIME_ALERT_TO
  if (!to) return logger.warn("UPTIME_ALERT_TO is not set; no mail sent", { subject })
  try {
    await sendEmail({ to, subject, text })
  } catch (error) {
    // A mail that fails must not stop the checks from being written.
    logger.error("Alert mail failed", { subject, error: String(error) })
  }
}

type Check = { monitor: string; checkedAt: Date; ok: boolean; status: number | null; latencyMs: number | null; error: string | null }
type Incident = { id: string; startedAt: Date }

async function connect() {
  if (!process.env.DATABASE_URL) throw new Error("Configure DATABASE_URL")
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10_000 })
  await client.connect()
  return client
}

/** Writes the checks kept so far and empties the list. */
async function flush(client: pg.Client, checks: Check[]) {
  if (!checks.length) return
  await client.query(
    `INSERT INTO uptime_checks (monitor, checked_at, ok, status, latency_ms, error)
     SELECT * FROM unnest($1::text[], $2::timestamptz[], $3::bool[], $4::int[], $5::int[], $6::text[])`,
    [
      checks.map((c) => c.monitor),
      checks.map((c) => c.checkedAt),
      checks.map((c) => c.ok),
      checks.map((c) => c.status),
      checks.map((c) => c.latencyMs),
      checks.map((c) => c.error),
    ]
  )
  checks.length = 0
}

/**
 * Writes the checks so far plus one change. A database that can't be reached
 * must not stop the checks or the mail: the checks stay kept for the next try.
 */
async function record(checks: Check[], change: (client: pg.Client) => Promise<unknown>) {
  try {
    const client = await connect()
    try {
      await flush(client, checks)
      await change(client)
    } finally {
      await client.end()
    }
  } catch (error) {
    logger.error("Writing to the database failed", { error: String(error) })
  }
}

/** The start of the minute after `date`. */
function nextMinute(date: Date) {
  const next = new Date(date)
  next.setUTCSeconds(0, 0)
  next.setUTCMinutes(next.getUTCMinutes() + 1)
  return next
}

export const uptimeCheck = schedules.task({
  id: "uptime-check",
  // One run an hour, on the hour; it checks every minute itself.
  cron: { pattern: "0 * * * *", window: "0m" },
  machine: "micro",
  // CPU time, not counting the waits between checks.
  maxDuration: 3600,
  queue: { concurrencyLimit: 1 },
  // The next hour is the retry.
  retry: { maxAttempts: 1 },
  run: async (payload) => {
    const hourStart = payload.timestamp
    const hourEnd = new Date(hourStart.getTime() + 60 * 60_000)

    // Where the previous run left off: open incidents and each monitor's last check.
    const lastOk = new Map<string, { ok: boolean; checkedAt: Date; error: string | null }>()
    const open = new Map<string, Incident>()
    // Without the database the checks and mails still run; this hour just starts blank.
    try {
      const start = await connect()
      try {
        const incidents = await start.query<{ id: string; monitor: string; started_at: Date }>(
          `SELECT DISTINCT ON (monitor) id, monitor, started_at FROM uptime_incidents
            WHERE ended_at IS NULL ORDER BY monitor, started_at DESC`
        )
        for (const row of incidents.rows) open.set(row.monitor, { id: row.id, startedAt: row.started_at })
        const last = await start.query<{ monitor: string; ok: boolean; checked_at: Date; error: string | null }>(
          `SELECT DISTINCT ON (monitor) monitor, ok, checked_at, error FROM uptime_checks
            WHERE checked_at > now() - interval '1 hour' ORDER BY monitor, checked_at DESC`
        )
        for (const row of last.rows) lastOk.set(row.monitor, { ok: row.ok, checkedAt: row.checked_at, error: row.error })

        if (hourStart.getUTCHours() === 3)
          await start.query(`DELETE FROM uptime_checks WHERE checked_at < now() - make_interval(days => $1)`, [KEEP_DAYS])
      } finally {
        await start.end()
      }
    } catch (error) {
      logger.error("Reading the previous state failed", { error: String(error) })
    }

    const kept: Check[] = []
    let checkedAt = hourStart
    let rounds = 0

    while (checkedAt < hourEnd) {
      const results = await Promise.all(MONITORS.map(probe))
      rounds++
      const changes: (() => Promise<void>)[] = []

      for (const result of results) {
        const { monitor } = result
        kept.push({ monitor: monitor.id, checkedAt, ok: result.ok, status: result.status, latencyMs: result.latencyMs, error: result.error })
        const before = lastOk.get(monitor.id)
        const incident = open.get(monitor.id)

        if (result.ok && incident) {
          open.delete(monitor.id)
          const endedAt = checkedAt
          changes.push(async () => {
            await record(kept, (client) =>
              client.query(`UPDATE uptime_incidents SET ended_at = $2 WHERE id = $1`, [incident.id, endedAt])
            )
            const lasted = duration(endedAt.getTime() - incident.startedAt.getTime())
            logger.info("Monitor is back", { monitor: monitor.id, lasted })
            await alert(
              `✅ ${monitor.name} is weer bereikbaar`,
              `${monitor.name} (${monitor.url}) doet het weer, na ${lasted} storing.\n\nhttps://status.jornboerema.nl`
            )
          })
        } else if (!result.ok && !incident && before && !before.ok) {
          // Down only when the check before this one failed too.
          const cause = before.error ?? result.error ?? "Onbekend"
          const next: Incident = { id: crypto.randomUUID(), startedAt: before.checkedAt }
          open.set(monitor.id, next)
          changes.push(async () => {
            await record(kept, (client) =>
              client.query(`INSERT INTO uptime_incidents (id, monitor, started_at, cause) VALUES ($1, $2, $3, $4)`, [
                next.id,
                monitor.id,
                next.startedAt,
                cause,
              ])
            )
            logger.warn("Monitor is down", { monitor: monitor.id, cause })
            await alert(
              `🔴 ${monitor.name} is onbereikbaar`,
              `${monitor.name} (${monitor.url}) geeft sinds ${next.startedAt.toLocaleTimeString("nl-NL", { timeZone: "Europe/Amsterdam" })} geen goed antwoord.\n\nOorzaak: ${cause}\n\nhttps://status.jornboerema.nl`
            )
          })
        }
        lastOk.set(monitor.id, { ok: result.ok, checkedAt, error: result.error })
      }

      for (const change of changes) await change()

      checkedAt = nextMinute(new Date())
      if (checkedAt >= hourEnd) break
      // Waits are checkpointed: no compute, and `kept` survives.
      await wait.until({ date: checkedAt })
    }

    await record(kept, async () => {})
    return { rounds, unwritten: kept.length }
  },
})
