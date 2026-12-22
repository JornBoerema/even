import { useEffect } from "react"
import { useSearchParams } from "react-router"
import type { WorkspaceSummary } from "@even/todo-core/workspaces"
import { SettingsDialog, type SettingsPage } from "@even/ui/components/settings-dialog"
import { AboutSettings, useAboutPage } from "@even/ui/components/desktop-app"
import { isShortcut } from "@even/ui/lib/shortcuts"
import { TODO_ON } from "@even/ui/lib/switches"
import { DesktopSettingsPages, useDesktopSettings } from "@even/ui/components/desktop-settings"
import { Folder, Kanban, Palette, UserCircle } from "@/components/icons"
import { ProjectsSettings, StatusesSettings, type BoardSettingsProps } from "./board-settings"
import { AppearanceSettings } from "./appearance-settings"
import { useI18n } from "@/i18n"
import { AccountSettings } from "./account-settings"

const PARAM = "settings"

/**
 * Settings modal, opened via `?settings=<page>` so it is linkable. In the desktop
 * app the settings of every app share one window, which this opens instead.
 */
export function useSettings() {
  const desktop = useDesktopSettings("todo")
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

/** The settings pages; in the desktop app only the lists' own ones. */
function useSettingsPages(desktop: boolean): SettingsPage[] {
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
    {
      id: "statuses",
      label: s.pages.statuses,
      icon: <Kanban aria-hidden="true" />,
      group: s.pages.workspaceGroup,
      keywords: words(s.keywords.statuses),
    },
    {
      id: "projects",
      label: s.pages.projects,
      icon: <Folder aria-hidden="true" />,
      group: s.pages.workspaceGroup,
      keywords: words(s.keywords.projects),
    },
    // Only in the desktop app: its version and updates.
    ...(about ? [about] : []),
  ]
  // In the desktop app the window already has the account, appearance and about pages;
  // this adds the lists' own pages. The boards' pages go when the lists are switched off.
  const elsewhere = ["account", "appearance", "about", ...(TODO_ON ? [] : ["statuses", "projects"])]
  return desktop ? all.filter((p) => !elsewhere.includes(p.id)) : all
}

/**
 * The lists' pages in the desktop app's settings from the moment it starts, so they
 * are listed together with the other apps' pages, also before the lists first open.
 * The lists draw a page's content once they run (see {@link WorkspaceSettings}).
 */
export function DesktopSettingsNav() {
  const pages = useSettingsPages(true)
  return <DesktopSettingsPages app="todo" pages={pages}>{() => null}</DesktopSettingsPages>
}

export function WorkspaceSettings({
  user,
  activeWorkspace,
  board,
}: {
  user: { id: string; name: string; email: string }
  activeWorkspace: WorkspaceSummary
  /** The open workspace's data, for the board settings (statuses, projects). */
  board: Omit<BoardSettingsProps, "workspaceId">
}) {
  const { page, open, close, setPage } = useSettings()
  const desktop = useDesktopSettings("todo") !== null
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
  const pages = useSettingsPages(desktop)
  const { t } = useI18n()
  const active = pages.some((p) => p.id === page) ? page! : "account"
  const content = (id: string) =>
    id === "account" ? (
      <AccountSettings user={user} />
    ) : id === "appearance" ? (
      <AppearanceSettings />
    ) : id === "about" ? (
      <AboutSettings />
    ) : id === "statuses" ? (
      <StatusesSettings workspaceId={activeWorkspace.id} {...board} />
    ) : (
      <ProjectsSettings workspaceId={activeWorkspace.id} {...board} />
    )
  if (desktop) return <DesktopSettingsPages app="todo" pages={pages}>{content}</DesktopSettingsPages>
  return (
    <SettingsDialog
      open={page !== null}
      onOpenChange={(open) => !open && close()}
      pages={pages}
      activePage={active}
      onActivePageChange={(id) => setPage(id, true)}
      labels={t.settings.dialog}
    >
      {content(active)}
    </SettingsDialog>
  )
}
