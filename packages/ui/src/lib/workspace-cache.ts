import type { QueryKey } from "@tanstack/react-query"
import { sharedQueryClient } from "./query-client"

/**
 * What is kept on this device: the organizations, a workspace's lists, tasks and
 * notes, and its members. Shown at once at the next start, refreshed behind.
 * Mail is not kept here.
 */
const KEPT = new Set(["workspaces", "workspace", "workspace-members", "api-config"])

const keep = (key: QueryKey) => typeof key[0] === "string" && KEPT.has(key[0])

/**
 * The cache Even doen, Even noteren, the dashboard and the organizations share:
 * they read the same workspace, so it is fetched once for all of them.
 */
export function workspaceQueryClient() {
  return sharedQueryClient("workspace", keep)
}
