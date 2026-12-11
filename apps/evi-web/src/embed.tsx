import { useEffect, useMemo } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Route, Routes } from "react-router"
import { EmbedRouter } from "@even/ui/components/embed-router"
import { useOrganizations } from "@even/ui/components/organizations"
import { TooltipProvider } from "@even/ui/components/tooltip"
import { I18nProvider } from "@/i18n"
import { setEviOrganization } from "@/lib/api"
import { EviSettings } from "@/components/settings"
import { Root } from "./app"
import "./evi.css"

/**
 * Evi inside the Even shell (the desktop app, and app.jornboerema.nl): your
 * conversations with the assistant. The shell provides the theme, the toaster
 * and signing in; this keeps its own router and cache. The open conversation
 * is in the address as ?chat=….
 */
export function EviEmbed() {
  const organizationId = useOrganizations()?.active.id ?? null
  setEviOrganization(organizationId)
  // Conversations are a person's own, whichever organization the rail shows.
  const client = useMemo(() => new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 15000 } } }), [])
  // Access comes with Even mailen in the organization shown, so it is asked again there.
  useEffect(() => {
    void client.invalidateQueries({ queryKey: ["evi", "chats"] })
  }, [client, organizationId])
  return (
    <I18nProvider>
      <QueryClientProvider client={client}>
        <TooltipProvider delayDuration={500}>
          <EviSettings />
          <EmbedRouter app="evi" query>
            <Routes>
              <Route path="*" element={<Root />} />
            </Routes>
          </EmbedRouter>
        </TooltipProvider>
      </QueryClientProvider>
    </I18nProvider>
  )
}
