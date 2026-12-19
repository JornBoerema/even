import "@/lib/zod"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { App } from "./app"
import { I18nProvider } from "./i18n"
import "./popup.css"

// The browser's own light or dark.
const dark = window.matchMedia("(prefers-color-scheme: dark)")
const apply = () => document.documentElement.classList.toggle("dark", dark.matches)
apply()
dark.addEventListener("change", apply)

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <I18nProvider>
      <App />
    </I18nProvider>
  </StrictMode>
)
