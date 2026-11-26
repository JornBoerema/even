import pg from "pg"
import { DAYS, MONITORS, type StatusData } from "../src/monitors.js"

/**
 * GET /api/status: what status.jornboerema.nl draws. Whether each service is up
 * right now it asks the services itself; the 90 days and the incidents come
 * from what the Trigger.dev task `uptime-check` writes to Neon (checks once an
 * hour, incidents at once). Cached at Vercel's edge for 30 seconds, so a busy
 * page during an outage costs one round a half minute.
 */

let pool: pg.Pool | undefined

function db() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL ontbreekt.")
  return (pool ??= new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2, idleTimeoutMillis: 10_000 }))
}

const ZONE = "Europe/Amsterdam"
const TIMEOUT_MS = 8_000

type Live = { id: string; ok: boolean; checkedAt: Date; latencyMs: number | null }

/** One knock, as the uptime task does it; the API must also say it is fine. */
async function probe({ id, url }: (typeof MONITORS)[number]): Promise<Live> {
  const started = performance.now()
  try {
    const response = await fetch(url, {
      headers: { "User-Agent": "EvenStatus/1 (+https://status.jornboerema.nl)", "Cache-Control": "no-cache" },
      redirect: "follow",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const body = await response.text()
    const latencyMs = Math.round(performance.now() - started)
    const ok = response.ok && (id !== "api" || body.includes('"ok":true'))
    return { id, ok, checkedAt: new Date(), latencyMs }
  } catch {
    return { id, ok: false, checkedAt: new Date(), latencyMs: null }
  }
}

export async function readStatus(): Promise<StatusData> {
  const ids = MONITORS.map((m) => m.id)
  // Without the history the page still says what is up right now.
  const orNothing = (error: unknown) => {
    console.error("Status history unavailable", error)
    return { rows: [] }
  }
  const [live, days, incidents] = await Promise.all([
    Promise.all(MONITORS.map(probe)),
    db().query<{ monitor: string; day: string; total: number; ok: number }>(
      `SELECT monitor, to_char(checked_at AT TIME ZONE $2, 'YYYY-MM-DD') AS day,
              count(*)::int AS total, count(*) FILTER (WHERE ok)::int AS ok
         FROM uptime_checks
        WHERE monitor = ANY($1) AND checked_at >= (date_trunc('day', now() AT TIME ZONE $2) - make_interval(days => $3)) AT TIME ZONE $2
        GROUP BY 1, 2`,
      [ids, ZONE, DAYS - 1]
    ).catch(orNothing),
    db().query<{ monitor: string; started_at: Date; ended_at: Date | null; cause: string }>(
      `SELECT monitor, started_at, ended_at, cause FROM uptime_incidents
        WHERE monitor = ANY($1) AND (ended_at IS NULL OR started_at > now() - make_interval(days => $2))
        ORDER BY started_at DESC LIMIT 30`,
      [ids, DAYS]
    ).catch(orNothing),
  ])

  // The last DAYS calendar days in Amsterdam, oldest first.
  const today = new Date(new Date().toLocaleString("en-US", { timeZone: ZONE }))
  const calendar = Array.from({ length: DAYS }, (_, i) => {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (DAYS - 1 - i))
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
  })

  const monitors = MONITORS.map(({ id }) => {
    const last = live.find((row) => row.id === id)
    const rows = days.rows.filter((row) => row.monitor === id)
    const total = rows.reduce((sum, row) => sum + row.total, 0)
    const ok = rows.reduce((sum, row) => sum + row.ok, 0)
    return {
      id,
      up: last ? last.ok : null,
      lastCheckAt: last?.checkedAt.toISOString() ?? null,
      latencyMs: last?.latencyMs ?? null,
      uptime: total ? ok / total : null,
      days: calendar.map((day) => {
        const row = rows.find((r) => r.day === day)
        return { day, total: row?.total ?? 0, ok: row?.ok ?? 0 }
      }),
    }
  })

  const lastCheck = live.reduce<Date | null>((max, row) => (!max || row.checkedAt > max ? row.checkedAt : max), null)
  return {
    generatedAt: new Date().toISOString(),
    lastCheckAt: lastCheck?.toISOString() ?? null,
    monitors,
    incidents: incidents.rows.map((row) => ({
      monitor: row.monitor as StatusData["incidents"][number]["monitor"],
      startedAt: row.started_at.toISOString(),
      endedAt: row.ended_at?.toISOString() ?? null,
      cause: row.cause,
    })),
  }
}

export async function GET() {
  try {
    return Response.json(await readStatus(), {
      headers: { "Cache-Control": "public, max-age=0, s-maxage=30, stale-while-revalidate=120" },
    })
  } catch (error) {
    console.error("Status lezen mislukt", error)
    return Response.json({ error: "unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } })
  }
}
