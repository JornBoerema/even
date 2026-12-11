import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { identifyClient } from "@even/auth/client"
import "./tailwind.css"
import "@even/ui/sidebar.css"
import "@even/ui/auth.css"
import "@even/ui/spotlight.css"
import "@even/shell/shell.css"
import "./app.css"
import { App } from "./app"
import { countPageViews } from "./stats"

// A tab left open for days runs an old build. When the API no longer answers
// it, loading the page again brings the new one; once, so a build that is
// still too old doesn't reload forever.
identifyClient(`web/${import.meta.env.VITE_EVEN_RELEASE}`, () => {
  const KEY = "even.reloaded-for-update"
  if (Date.now() - Number(sessionStorage.getItem(KEY)) < 5 * 60_000) return
  sessionStorage.setItem(KEY, String(Date.now()))
  window.location.reload()
})

countPageViews()

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
