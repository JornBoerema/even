import { useEffect } from "react"
import { useSearchParams } from "react-router"
import { SettingsDialog, type SettingsPage } from "@even/ui/components/settings-dialog"
import { AboutSettings, useAboutPage } from "@even/ui/components/desktop-app"
import { isShortcut } from "@even/ui/lib/shortcuts"
import { DesktopSettingsPages, useDesktopSettings } from "@even/ui/components/desktop-settings"
import { Palette, UserCircle } from "@/components/icons"
import { AppearanceSettings } from "./appearance-settings"
import { useI18n } from "@/i18n"
import { AccountSettings } from "./account-settings"

const PARAM = "settings"

/**
 * Settings modal, opened via `?settings=<page>` so it is linkable. In the desktop
 * app the settings of every app share one window, which this opens instead.
 */
export function useSettings() {
  const desktop = useDesktopSettings("notes")
  const [params, setParams] = useSearchParams()
  const page = params.get(PARAM)
  const setPage = (next: string | null, replace = false) =>
    setParams(
      (current) => {
        const updated = new URLSearchParams(current)
        if (next) updated.set(PARAM, next)
        else updated.delete(PARAM)
        return updated
      },
      { replace }
    )
  if (desktop) return { page: null, open: (id?: string) => desktop.open(id), close: desktop.close, setPage }
  return { page, open: (id = "account") => setPage(id), close: () => setPage(null), setPage }
}

export function WorkspaceSettings({ user }: { user: { id: string; name: string; email: string } }) {
  const { page, open, close, setPage } = useSettings()
  const desktop = useDesktopSettings("notes") !== null
  useEffect(() => {
    // ⌘, / Ctrl+, opens settings, like most desktop apps.
    const onKeyDown = (event: KeyboardEvent) => {
      if (isShortcut(event, "general.settings")) {
        event.preventDefault()
        open()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  })
  const { t } = useI18n()
  const s = t.settings
  const words = (list: string) => list.split(" | ")
  const about = useAboutPage()
  // Page ids are part of the URL (?settings=…) and stay the same in every language.
  const all: SettingsPage[] = [
    {
      id: "account",
      label: s.pages.account,
      icon: <UserCircle aria-hidden="true" />,
      keywords: words(s.keywords.account),
    },
    {
      id: "appearance",
      label: s.pages.appearance,
      icon: <Palette aria-hidden="true" />,
      keywords: words(s.keywords.appearance),
    },
    // Only in the desktop app: its version and updates.
    ...(about ? [about] : []),
  ]
  // In the desktop app the window already has the account, appearance and about pages,
  // so notes add none.
  const pages = desktop ? [] : all
  const active = pages.some((p) => p.id === page) ? page! : "account"
  const content = (id: string) =>
    id === "account" ? (
      <AccountSettings user={user} />
    ) : id === "appearance" ? (
      <AppearanceSettings />
    ) : (
      <AboutSettings />
    )
  if (desktop) return <DesktopSettingsPages app="notes" pages={pages}>{content}</DesktopSettingsPages>
  return (
    <SettingsDialog
      open={page !== null}
      onOpenChange={(open) => !open && close()}
      pages={pages}
      activePage={active}
      onActivePageChange={(id) => setPage(id, true)}
      labels={s.dialog}
    >
      {content(active)}
    </SettingsDialog>
  )
}
