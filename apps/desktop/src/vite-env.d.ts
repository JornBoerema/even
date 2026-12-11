/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_API_URL: string
  readonly VITE_WEB_URL: string
  /** The app's version, or "dev" while developing. */
  readonly VITE_EVEN_VERSION: string
}
