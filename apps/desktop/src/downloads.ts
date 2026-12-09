import { invoke } from "@tauri-apps/api/core"
import { setFileSaver } from "@even/mail-web/embed"

/**
 * Attachments go straight to the Downloads folder (src-tauri/src/downloads.rs),
 * and "Open" in the toast opens them in the app that belongs to them.
 */
export function saveDownloadsToDisk() {
  setFileSaver(async (name, blob) => {
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const path = await invoke<string>("save_download", bytes, {
      headers: { "x-file-name": encodeURIComponent(name) },
    })
    return { open: () => void invoke("open_download", { path }).catch(() => {}) }
  })
}
