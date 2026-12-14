export const API_URL = import.meta.env.VITE_API_URL.replace(/\/$/, "")
export const APP_URL = import.meta.env.VITE_APP_URL.replace(/\/$/, "")
export const CLIENT = `extension/${import.meta.env.VITE_EXTENSION_VERSION}`

/** The vault locks itself after this long without being used. */
export const AUTO_LOCK_MINUTES = 15
/** A copied secret leaves the clipboard after this long. */
export const CLIPBOARD_SECONDS = 30
