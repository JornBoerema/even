import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { invoke } from "@tauri-apps/api/core"
import "@even/ui/globals.css"
import { ThemeProvider } from "@even/ui/lib/theme"
import { Toaster } from "@even/ui/components/sonner"
import { I18nProvider, useI18n } from "./i18n"
import { Permission } from "./permission"
import { Overlay } from "./overlay"
import { Preview } from "./preview"

// Load only this window's tools before mounting. In particular, selection
// overlays and previews don't need to start Konva or the settings UI.
async function windowContent() {
  const params = new URLSearchParams(window.location.search)
  const captureId = params.get("capture")
  const overlayId = params.get("overlay")
  const previewId = params.get("preview")
  if (overlayId) return <Overlay id={overlayId} mode={params.get("mode") === "window" ? "window" : "area"} />
  if (previewId) return <Preview id={previewId} path={params.get("path")} historyId={params.get("history")} />
  if (captureId) {
    const { Editor } = await import("./editor")
    return <Editor id={captureId} historyId={params.get("history")} />
  }
  if (params.has("settings")) {
    const { SettingsWindow } = await import("./settings")
    return <SettingsWindow />
  }
  if (params.has("history")) {
    const { HistoryWindow } = await import("./history")
    return <HistoryWindow />
  }
  return <Permission />
}

function Retry() {
  const { t } = useI18n()
  return (
    <div className="flex h-full items-center justify-center gap-3 bg-background text-sm text-foreground">
      <p role="alert">{t.editor.failed}</p>
      <button className="underline" onClick={() => location.reload()}>{t.editor.retry}</button>
    </div>
  )
}

async function mount() {
  const content = await windowContent().catch((error) => {
    console.error("Could not load window", error)
    const id = new URLSearchParams(location.search).get("capture")
    if (id) void invoke("editor_ready", { id })
    return <Retry />
  })
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <ThemeProvider>
        <I18nProvider>
          {content}
          <Toaster position="bottom-center" />
        </I18nProvider>
      </ThemeProvider>
    </StrictMode>
  )
}

void mount()
