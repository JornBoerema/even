import { Route, Routes } from "react-router"
import { EmbedRouter } from "@even/ui/components/embed-router"
import { TooltipProvider } from "@even/ui/components/tooltip"
import { I18nProvider } from "@/i18n"
import { Root } from "./app"
import "./vault.css"

// For the desktop app, which passes an open vault on to the browser extension.
export { answerBridge, provideBridge } from "./lib/store"

/**
 * Even inloggen inside the Even shell (the desktop app, and app.jornboerema.nl).
 * The shell provides the theme, the toaster and signing in. What the vault shows
 * is never written to the address: a title or an item's id tells too much.
 */
export function VaultEmbed() {
  return (
    <I18nProvider>
      <TooltipProvider delayDuration={500}>
        <EmbedRouter app="passwords">
          <Routes>
            <Route path="*" element={<Root />} />
          </Routes>
        </EmbedRouter>
      </TooltipProvider>
    </I18nProvider>
  )
}
