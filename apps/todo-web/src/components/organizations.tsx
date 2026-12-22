import { useMemo, type ReactNode } from "react"
import {
  OrganizationsProvider,
  type OrganizationSummary,
} from "@even/ui/components/organizations"
import { authClient } from "@/lib/auth-client"
import { useWorkspaces } from "@/lib/workspaces"

/**
 * The one workspace for the Even shell: the user's own. Even is one person's app,
 * so there is nothing to pick; the apps still read its id, which their lists,
 * mailboxes and calendars hang on.
 */
export function ShellOrganizations({ children }: { children: ReactNode }) {
  const session = authClient.useSession()
  const user = session.data?.user
  const organizations = useWorkspaces(user?.id ?? "")
  const list = organizations.data
  const refetch = organizations.refetch

  const value = useMemo(() => {
    const active = list?.find((item) => item.personal) ?? list?.[0]
    if (!active) return null
    return {
      organizations: [active] as OrganizationSummary[],
      active: active as OrganizationSummary,
      select: () => {},
      refresh: async () => {
        await refetch()
      },
    }
  }, [list, refetch])

  return <OrganizationsProvider value={value}>{children}</OrganizationsProvider>
}
