import { invoke } from "@tauri-apps/api/core"
import { setFileSaver } from "@even/ui/lib/downloads"

/**
 * What an Even app downloads goes straight to the Downloads folder
 * (src-tauri/src/downloads.rs); the toast can then open it in the app that
 * belongs to it, or show it in Finder.
 */
export function saveDownloadsToDisk() {
  setFileSaver(async (name, blob) => {
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const path = await invoke<string>("save_download", bytes, {
      headers: { "x-file-name": encodeURIComponent(name) },
    })
    return {
      open: () => void invoke("open_download", { path }).catch(() => {}),
      reveal: () => void invoke("reveal_download", { path }).catch(() => {}),
    }
  })
}
