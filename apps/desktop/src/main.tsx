import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { identifyClient, setWebOrigin } from "@even/auth/client"
import "./tailwind.css"
import "@even/ui/sidebar.css"
import "@even/ui/auth.css"
import "@even/ui/spotlight.css"
import "@even/shell/shell.css"
import { Desktop } from "./desktop"
import { keepMailOnDisk } from "./mail-storage"
import { saveDownloadsToDisk } from "./downloads"
import { offerDeviceCalendars } from "./device-calendars"
import { requireUpdate } from "./updates"

// Links in e-mails, hand-offs to the browser and signing in all go to the Even web app.
setWebOrigin(import.meta.env.VITE_WEB_URL)
// The API stops answering a version that is too old; the window then asks to update.
identifyClient(`desktop/${import.meta.env.VITE_EVEN_VERSION}`, requireUpdate)

// Before the mail mounts: it reads its cache from the app's database from the start.
keepMailOnDisk()
saveDownloadsToDisk()
offerDeviceCalendars()

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Desktop />
  </StrictMode>
)
