import { useEffect } from "react"
import { QueryClientProvider } from "@tanstack/react-query"
import { workspaceQueryClient } from "@even/ui/lib/workspace-cache"
import { MotionConfig } from "motion/react"
import { BrowserRouter, Route, Routes } from "react-router"
import { ToAccountSite } from "@even/ui/components/account-site"
import { EmbedRouter } from "@even/ui/components/embed-router"
import { I18nProvider } from "./i18n"
import { HomePage } from "./pages/home"
import { AuthLayout } from "./pages/auth-layout"
import { InvitationPage } from "./pages/invitation"
import { SharedListPage } from "./pages/shared-list"
import { Providers } from "./providers"
import "./app.css"

export { authClient } from "./lib/auth-client"

/** The notes lost their session; the shell starts again at signing in. */
function SignedOut() {
  useEffect(() => window.location.reload(), [])
  return null
}

/** The notes are lists of the workspace the tasks read too: one cache for both. */
const useQueryClient = workspaceQueryClient

/**
 * Even noteren inside the Even shell (the desktop app, and app.jornboerema.nl). The shell
 * provides the theme, the toaster and signing in; this keeps its own router, and shares
 * the workspace cache with the tasks.
 */
export function NotesEmbed() {
  const client = useQueryClient()
  return (
    <I18nProvider>
      <QueryClientProvider client={client}>
        <MotionConfig reducedMotion="user">
          <EmbedRouter app="notes" query>
            <Routes>
              <Route index element={<HomePage />} />
              <Route path="*" element={<SignedOut />} />
            </Routes>
          </EmbedRouter>
        </MotionConfig>
      </QueryClientProvider>
    </I18nProvider>
  )
}

/** Leaves these pages for the app itself, which the shell holds. */
function ToApp({ base }: { base: string }) {
  useEffect(() => window.location.replace(base), [base])
  return null
}

/**
 * The pages people reach without the app around them: a shared link and an
 * invitation. On the web the shell shows these on their own, under `base`.
 */
export function NotesPublic({ base }: { base: string }) {
  return (
    <Providers>
      <BrowserRouter basename={base}>
        <Routes>
          <Route path="shared/:token" element={<SharedListPage />} />
          {/* An invitation offers both; the account site sends people back to it. */}
          <Route path="login" element={<ToAccountSite path="/login" base={base} />} />
          <Route path="signup" element={<ToAccountSite path="/signup" base={base} />} />
          <Route element={<AuthLayout />}>
            <Route path="invite/:token" element={<InvitationPage />} />
          </Route>
          <Route path="*" element={<ToApp base={base} />} />
        </Routes>
      </BrowserRouter>
    </Providers>
  )
}
