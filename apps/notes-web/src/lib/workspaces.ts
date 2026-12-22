import { useQuery } from "@tanstack/react-query"
import type { WorkspaceSummary } from "@even/todo-core/workspaces"
import { apiFetch } from "@/lib/api"
import { useI18n } from "@/i18n"

async function getJson<T>(path: string, fallbackError: string): Promise<T> {
  const response = await apiFetch(path)
  const body = await response.json().catch(() => null)
  if (!response.ok) throw new Error(body?.error ?? fallbackError)
  return body
}

export function useWorkspaces(userId: string, enabled = true) {
  const { t } = useI18n()
  return useQuery({
    enabled: enabled && !!userId,
    queryKey: ["workspaces", userId],
    queryFn: () => getJson<WorkspaceSummary[]>("/api/workspaces", t.workspace.errors.noConnection),
  })
}
