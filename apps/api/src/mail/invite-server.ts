import { matchInvite, type MailInviteView } from "@even/mail-core/mail-invite"
import { listEvents } from "../plan/calendar-server"
import { report } from "../lib/report"
import { withAccessToken, type MailViewer } from "./accounts-server"
import type { Conversation } from "./threads-server"

const HOUR_MS = 60 * 60 * 1000

/**
 * The invitation in one message of a conversation, and where it already stands in
 * the viewer's calendars: placed there by the provider (to answer) or copied in.
 */
export async function readInvite(
  viewer: MailViewer,
  { account }: Conversation,
  messageId: string,
  timeZone: string
): Promise<MailInviteView> {
  const invite = await withAccessToken(account, (provider, token) => provider.getInvite(token, messageId, timeZone))
  if (!invite) return { invite: null, match: null }
  // A day wide either way of the start catches an all-day event in any zone.
  const start = new Date(invite.start).getTime()
  const found = await listEvents(viewer, new Date(start - 14 * HOUR_MS), new Date(start + 14 * HOUR_MS), timeZone, new Set())
    .then((result) => result.events)
    .catch((error) => {
      // The invitation still shows; only whether it is in a calendar is unknown.
      report("Invitation calendars failed", error)
      return []
    })
  return { invite, match: matchInvite(invite, found) }
}
