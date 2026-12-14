/**
 * Saving a file the user downloads. In the browser that is the browser's own
 * download; the desktop app saves it to the Downloads folder itself
 * (src-tauri/src/downloads.rs) so it can open it afterwards.
 */
export type SavedFile = {
  /** Opens what was saved, when this place can. */
  open?: () => void
  /** Shows where it was saved (Finder, Explorer); only the desktop app can. */
  reveal?: () => void
}

export type FileSaver = (name: string, blob: Blob) => Promise<SavedFile>

/** How long "Open" in the browser keeps the file at hand. */
const KEEP_MS = 10 * 60 * 1000

const browserSaver: FileSaver = async (name, blob) => {
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), KEEP_MS)
  // The browser cannot open the copy in Downloads; a tab with the same file is the next best.
  return { open: () => window.open(url, "_blank", "noopener,noreferrer") }
}

let saver: FileSaver = browserSaver

export function setFileSaver(next: FileSaver) {
  saver = next
}

export const saveFile: FileSaver = (name, blob) => saver(name, blob)
