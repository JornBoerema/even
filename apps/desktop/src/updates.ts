import { useEffect, useMemo, useState } from "react"
import { getVersion } from "@tauri-apps/api/app"
import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { useCurrentLanguage } from "@even/i18n/react"
import type { DesktopApp, DesktopTexts } from "@even/ui/components/desktop-app"

const TEXTS: Record<"en" | "nl", DesktopTexts> = {
  en: {
    about: "About",
    app: "App",
    version: "Version",
    versionHelp: "The version of Even on this computer.",
    ready: (version) => `Version ${version} is downloaded and installs when Even restarts.`,
    checkFailed: "Couldn't check for updates. Try again in a moment.",
    check: "Check for updates",
    checking: "Checking…",
    upToDate: "Up to date",
    restart: "Restart to update",
    restarting: "Restarting…",
    download: "Download page",
    downloadHelp: "Even for your other computers, on Mac and Windows.",
    open: "Open",
    legal: "Legal",
    privacy: "Privacy policy",
    privacyHelp: "How Even mailen handles your mail and data.",
    source: "Source code",
    sourceHelp: "Every Even app is open source on GitHub.",
    view: "View",
  },
  nl: {
    about: "Over",
    app: "App",
    version: "Versie",
    versionHelp: "De versie van Even op deze computer.",
    ready: (version) => `Versie ${version} is gedownload en wordt geïnstalleerd als Even herstart.`,
    checkFailed: "Zoeken naar updates lukte niet. Probeer het zo nog eens.",
    check: "Zoek naar updates",
    checking: "Zoeken…",
    upToDate: "Bijgewerkt",
    restart: "Herstart om bij te werken",
    restarting: "Herstarten…",
    download: "Downloadpagina",
    downloadHelp: "Even voor je andere computers, op Mac en Windows.",
    open: "Openen",
    legal: "Juridisch",
    privacy: "Privacybeleid",
    privacyHelp: "Hoe Even mailen met je mail en gegevens omgaat.",
    source: "Broncode",
    sourceHelp: "Elke Even-app is open source op GitHub.",
    view: "Bekijken",
  },
}

const check = () => invoke<string | null>("check_for_update")
const install = () => invoke<void>("install_update")

/**
 * What the apps inside Even get to know about it: its version and a downloaded
 * update, for the About settings and the "Restart to update" button.
 */
export function useDesktopApp(): DesktopApp | null {
  const [version, setVersion] = useState<string | null>(null)
  const [ready, setReady] = useState<string | null>(null)
  const language = useCurrentLanguage()
  useEffect(() => {
    void getVersion().then(setVersion)
    void invoke<string | null>("ready_update").then((found) => found && setReady(found))
    const unlisten = listen<string>("update-ready", (event) => setReady(event.payload))
    return () => void unlisten.then((stop) => stop())
  }, [])
  return useMemo(
    () =>
      version
        ? {
            version,
            ready,
            check: () => check().then((found) => (found && setReady(found), found)),
            install,
            texts: TEXTS[language] ?? TEXTS.en,
          }
        : null,
    [version, ready, language]
  )
}

/** The screen a too-old version shows instead of the apps. */
const REQUIRED_TEXTS = {
  en: {
    title: "Even needs an update",
    help: "This version is too old to work with your mail, tasks and notes.",
    downloading: "Downloading the update…",
    restart: "Restart to update",
    restarting: "Restarting…",
  },
  nl: {
    title: "Even heeft een update nodig",
    help: "Deze versie is te oud om met je mail, taken en notities te werken.",
    downloading: "De update wordt gedownload…",
    restart: "Herstart om bij te werken",
    restarting: "Herstarten…",
  },
}

const REQUIRED = "even:update-required"
let required = false

/** The API answered that this version is too old: the window shows only the update from here on. */
export function requireUpdate() {
  required = true
  window.dispatchEvent(new Event(REQUIRED))
}

/** Whether this version is too old to go on, so the apps make way for the update. */
export function useUpdateRequired() {
  const [value, setValue] = useState(required)
  useEffect(() => {
    const listener = () => setValue(true)
    window.addEventListener(REQUIRED, listener)
    // One asked for before this mounted.
    if (required) setValue(true)
    return () => window.removeEventListener(REQUIRED, listener)
  }, [])
  return value
}

/** How often to look again while the update isn't there yet, or the computer is offline. */
const RETRY_EVERY = 30_000

/**
 * The update a too-old version needs: downloads it, looking again until it is
 * there, and installs it when asked.
 */
export function useRequiredUpdate() {
  const [ready, setReady] = useState<string | null>(null)
  const language = useCurrentLanguage()
  useEffect(() => {
    if (ready) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    const look = () =>
      check()
        .catch(() => null)
        .then((found) => {
          if (stopped) return
          if (found) setReady(found)
          else timer = setTimeout(look, RETRY_EVERY)
        })
    void look()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [ready])
  return { ready, install, texts: REQUIRED_TEXTS[language] ?? REQUIRED_TEXTS.en }
}
