import { getDb, Prisma } from "@even/db"

/**
 * The screener: mail from someone new waits apart from the inbox until the user
 * lets them in or blocks them. Nothing moves at the provider for mail that
 * waits; it is only shown elsewhere here.
 *
 * A sender is known, and never waits, when the user let them in, wrote to them,
 * or had mail from them before the screener was turned on (or before the
 * mailbox was connected, whichever came last). Everyone else with mail in the
 * inbox is held: waiting, or blocked.
 *
 * A conversation waits only while everything in it comes from held senders, so
 * a stranger answering in a conversation the user takes part in stays in the inbox.
 */
export type Screening = {
  userId: string
  /** `scope` and `held`, to put after WITH. */
  cte: Prisma.Sql
}

/** The user's screener, or null while it is off. */
export async function screeningOf(userId: string): Promise<Screening | null> {
  const db = getDb()
  const saved = await db.mailPreferences.findUnique({
    where: { userId },
    select: { screener: true, screenerSince: true },
  })
  if (!saved?.screener || !saved.screenerSince) return null
  // Who is known is the same in every organization: all the user's mailboxes count.
  const accounts = await db.mailAccount.findMany({
    where: { connections: { some: { userId } } },
    select: { id: true, email: true },
  })
  if (accounts.length === 0) return null
  const ids = Prisma.join(accounts.map((account) => account.id))
  const own = Prisma.join(accounts.map((account) => account.email.toLowerCase()))
  const cte = Prisma.sql`
    scope AS (
      SELECT id, GREATEST(${saved.screenerSince}::timestamp, created_at) AS since
      FROM mail_accounts WHERE id IN (${ids})
    ),
    held AS (
      SELECT fresh.email FROM (
        SELECT DISTINCT lower(arrived.from_email) AS email
        FROM mail_messages arrived JOIN scope ON scope.id = arrived.account_id
        WHERE arrived.folder = 'inbox' AND arrived.received_at >= scope.since AND arrived.from_email IS NOT NULL
      ) fresh
      WHERE fresh.email NOT IN (${own})
        AND NOT EXISTS (
          SELECT 1 FROM mail_sender_rules rule
          WHERE rule.user_id = ${userId} AND rule.email = fresh.email AND rule.decision = 'allowed'
        )
        AND NOT EXISTS (
          SELECT 1 FROM mail_messages older JOIN scope ON scope.id = older.account_id
          WHERE lower(older.from_email) = fresh.email AND older.received_at < scope.since
            AND older.folder NOT IN ('spam', 'trash')
        )
        AND fresh.email NOT IN (
          SELECT lower(address->>'email')
          FROM mail_messages sent JOIN scope ON scope.id = sent.account_id,
            jsonb_array_elements(CASE WHEN jsonb_typeof(sent.to_addresses) = 'array' THEN sent.to_addresses ELSE '[]'::jsonb END) address
          WHERE sent.folder = 'sent' AND address->>'email' IS NOT NULL
        )
    )`
  return { userId, cte }
}

/**
 * Whether a message waits in the screener (or is blocked), for the row named
 * `alias` in a query that has the screening's CTEs.
 */
export function screened(alias: string) {
  const row = Prisma.raw(alias)
  return Prisma.sql`(
    ${row}.from_email IS NOT NULL AND lower(${row}.from_email) IN (SELECT email FROM held)
    AND NOT EXISTS (
      SELECT 1 FROM mail_messages beside
      WHERE beside.account_id = ${row}.account_id AND beside.thread_id = ${row}.thread_id
        AND beside.folder NOT IN ('spam', 'trash')
        AND (beside.from_email IS NULL OR lower(beside.from_email) NOT IN (SELECT email FROM held))
    )
  )`
}
