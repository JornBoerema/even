import { randomUUID } from "node:crypto"
import { getDb } from "@even/db"
import type { WorkspaceSummary } from "@even/todo-core/workspaces"
import type { Language } from "@even/i18n"
import { translate } from "../i18n"
import { ensureStatuses } from "./board-server"

/**
 * Even is one person's app: every user has one workspace, their personal
 * organization. The organizations table stays only as the storage their lists,
 * mailboxes and calendars hang on; nobody makes, joins or switches one.
 */
export async function listWorkspaces(userId: string, language: Language = "en"): Promise<WorkspaceSummary[]> {
  const id = await ensurePersonalOrganization(userId, language)
  const organization = await getDb().organization.findUniqueOrThrow({ where: { id }, select: { id: true, name: true } })
  return [{ ...organization, role: "owner", memberCount: 1, personal: true }]
}

/** The user's personal organization, made when it is missing. Two requests at once make one. */
export async function ensurePersonalOrganization(userId: string, language: Language = "en") {
  const db = getDb()
  return db.$transaction(async (tx) => {
    // One user at a time: lock the user row, then look.
    await tx.$queryRaw`select id from "user" where id = ${userId} for update`
    const existing = await tx.member.findFirst({
      where: { userId, organization: { personal: true } },
      select: { organizationId: true },
    })
    if (existing) return existing.organizationId
    const id = randomUUID()
    await tx.organization.create({
      data: {
        id,
        name: translate(language, "personalWorkspace"),
        slug: id,
        personal: true,
        members: { create: { id: randomUUID(), userId, role: "owner" } },
      },
    })
    await ensureStatuses(tx, id, language)
    return id
  })
}
