import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import type { MailDraftView } from "@even/mail-core/types"
import { errorText } from "@/lib/api"
import { Navigate, useLocation, useNavigate } from "react-router"
import { useCollapsibleSidebar } from "@even/ui/hooks/use-collapsible-sidebar"
import { cn } from "@even/ui/lib/utils"
import { shortcutOf } from "@even/ui/lib/shortcuts"
import { useOrganizations } from "@even/ui/components/organizations"
import type { MailThreadView } from "@even/mail-core/types"
import { linkedSettingsPage, MailSettings } from "@/components/mail-settings"
import { useDesktopSettings } from "@even/ui/components/desktop-settings"
import { useInvoices, useParcels, usePreferencesSync, useScreener, useSenders } from "@/lib/preferences"
import { useMailSearchCommands } from "@/components/mail-search-commands"
import { useShellSearch } from "@even/ui/components/shell-search"
import { ShortcutsSpotlight } from "@/components/shortcuts-spotlight"
import { Sidebar, type MailNavigation, type MailView } from "@/components/sidebar"
import { useI18n } from "@/i18n"
import { authClient } from "@/lib/auth-client"
import { forgetSignedOutUser, persistMailCache } from "@/lib/cache"
import { deleteDraft, DRAFTS_KEY, useDrafts, type DraftRef } from "@/lib/drafts"
import { linkedThread, useAccounts, useMailRealtime, useMailSync, useUnread } from "@/lib/mail"
import { useNewMailNotifications, useUnreadTitle } from "@/lib/notifications"
import { useSignatures } from "@/lib/signatures"
import { isWaiting } from "@/lib/undo"
import { InboxPage } from "@/pages/inbox"
import { AccessGate } from "@/components/access-gate"
import { MailLoading } from "@/components/mail-loading"

/** A provider redirect lands here with its result, which the settings report. */
const returnedFromProvider = () =>
  Boolean(window.location.search) && !new URLSearchParams(window.location.search).has("conversation")

/** Puts the lists kept in this browser back before the app shows anything. */
function WithCachedMail({ userId, children }: { userId: string; children: ReactNode }) {
  const queryClient = useQueryClient()
  const organizationId = useOrganizations()?.active.id ?? null
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const { unsubscribe, restored } = persistMailCache(queryClient, userId, organizationId)
    void restored.finally(() => setReady(true))
    return unsubscribe
  }, [queryClient, userId, organizationId])
  return ready ? children : <MailLoading />
}

/** The lists the dashboard may open. */
const DASHBOARD_VIEWS: MailView[] = ["inbox", "snoozed", "scheduled"]

function MailApp({ user }: { user: { id: string; name: string; email: string } }) {
  const sidebar = useCollapsibleSidebar()
  const accounts = useAccounts()
  // A mailbox hidden in the settings stays out of the sidebar and the lists; it still syncs.
  const list = useMemo(() => (accounts.data?.accounts ?? []).filter((account) => !account.hidden), [accounts.data])
  const { status: syncStatus, fetched: syncFetched } = useMailSync(accounts.data?.accounts)
  usePreferencesSync()
  useMailRealtime(user.id)
  const [filter, setFilter] = useState("")
  const [view, setView] = useState<MailView>("inbox")
  // Parcels turned off, here or on another device, takes its list away.
  const parcels = useParcels()
  const tidy = useSenders()
  const invoices = useInvoices()
  const screener = useScreener()
  useEffect(() => {
    if (
      (!parcels && view === "parcels") ||
      (!tidy && view === "senders") ||
      (!invoices && view === "invoices") ||
      (!screener && view === "screener")
    )
      setView("inbox")
  }, [parcels, tidy, invoices, screener, view])
  // A new key starts a fresh composer, for a new message or another draft.
  const [compose, setCompose] = useState<{ key: number; draft: DraftRef | null } | null>(null)
  const [composeDraftId, setComposeDraftId] = useState<string | null>(null)
  // A link from Even doen opens its mail straight away; the address then goes back to plain.
  const [open, setOpen] = useState<MailThreadView | null>(() => linkedThread(window.location.search))
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has("conversation"))
      window.history.replaceState(window.history.state, "", window.location.pathname)
  }, [])
  // The dashboard opens a conversation (`?open=<id>&account=…&subject=…`) or a list
  // (`?view=snoozed`) here; the address then goes back to plain.
  const location = useLocation()
  const navigate = useNavigate()
  useEffect(() => {
    const params = new URLSearchParams(location.search)
    const id = params.get("open")
    const asked = params.get("view")
    // A draft made elsewhere (Evi's), to finish writing here.
    const draft = params.get("draft")
    const draftAccount = params.get("account")
    if (draft && draftAccount) {
      setOpen(null)
      setComposeHidden(false)
      setComposeDraftId(draft)
      setCompose((current) => ({ key: (current?.key ?? 0) + 1, draft: { accountId: draftAccount, id: draft } }))
      navigate("/", { replace: true })
      return
    }
    if (!id && !asked) return
    setFilter("")
    if (asked && DASHBOARD_VIEWS.includes(asked as MailView)) setView(asked as MailView)
    if (id) {
      setView("inbox")
      setOpen({
        id,
        accountId: params.get("account") ?? "",
        subject: params.get("subject") ?? "",
        snippet: "",
        fromName: null,
        fromEmail: null,
        receivedAt: new Date().toISOString(),
        isRead: true,
        isStarred: false,
        hasAttachments: false,
        messageCount: 1,
      })
    }
    navigate("/", { replace: true })
  }, [location.search, navigate])
  const [composeHidden, setComposeHidden] = useState(false)
  const hideCompose = useCallback(() => setComposeHidden(true), [])
  const showCompose = useCallback(() => {
    setOpen(null)
    setComposeHidden(false)
  }, [])
  const closeCompose = useCallback(() => {
    setCompose(null)
    setComposeDraftId(null)
    setComposeHidden(false)
  }, [])
  const [settingsOpen, setSettingsOpen] = useState(returnedFromProvider)
  // In the desktop app one window holds every app's settings.
  const desktopSettings = useDesktopSettings("mail")
  // The page to open at, or the first one.
  const [settingsPage, setSettingsPage] = useState<string | undefined>()
  const openSettings = (page?: string) => {
    if (desktopSettings) return desktopSettings.open(page)
    setSettingsPage(page)
    setSettingsOpen(true)
  }
  // Back from connecting a mailbox or a service: the shared settings open at its page, as the app's own would.
  useEffect(() => {
    if (desktopSettings && returnedFromProvider()) desktopSettings.open(linkedSettingsPage())
    // Once, with the address the page was loaded on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const [editingSidebar, setEditingSidebar] = useState(false)
  // ⌘K, the search field and / open the shell's one search; mail offers its places in it.
  const shellSearch = useShellSearch()
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const hasActive = list.some((account) => account.status === "active")
  const drafts = useDrafts(hasActive)
  // Loaded up front, so a new message has its signature from the start.
  useSignatures()
  const { t } = useI18n()
  const unread = useUnread(hasActive)
  useUnreadTitle(unread.data?.count, "Even mailen")
  const notificationTexts = useMemo(
    () => ({ newMail: t.notifications.newMail, unknownSender: t.inbox.unknownSender, noSubject: t.inbox.noSubject }),
    [t]
  )
  useNewMailNotifications(unread.data?.latest, notificationTexts, (thread) => {
    setView("inbox")
    setFilter("")
    setOpen(thread)
  })

  const queryClient = useQueryClient()
  const [discardRequest, setDiscardRequest] = useState(0)
  const removeDraft = (draft: DraftRef) => {
    if (compose && draft.id === composeDraftId) return setDiscardRequest((count) => count + 1)
    type List = { drafts: MailDraftView[]; failedAccounts: string[] }
    queryClient.setQueryData<List>(
      DRAFTS_KEY,
      (data) => data && { ...data, drafts: data.drafts.filter((item) => item.id !== draft.id) }
    )
    deleteDraft(draft)
      .catch((error: unknown) => toast.error(errorText(error)))
      .finally(() => void queryClient.invalidateQueries({ queryKey: DRAFTS_KEY }))
  }

  const startCompose = (draft: DraftRef | null) => {
    setOpen(null)
    setComposeHidden(false)
    // The draft being written is already open; bring it back instead of reloading it.
    if (compose && (draft === null ? compose.draft === null && !composeDraftId : draft.id === composeDraftId))
      return
    setComposeDraftId(draft?.id ?? null)
    setCompose((current) => ({ key: (current?.key ?? 0) + 1, draft }))
  }

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.repeat) return
      const shortcut = shortcutOf(event, ["mail.shortcuts", "general.settings"])
      // ? lists every shortcut, unless it is being typed or a dialog is open.
      if (shortcut === "mail.shortcuts") {
        if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return
        event.preventDefault()
        setShortcutsOpen(true)
      } else if (shortcut === "general.settings") {
        event.preventDefault()
        openSettings()
      }
    }
    document.addEventListener("keydown", keydown)
    // A send or move that can still be undone would otherwise go in a hurry, or not at all.
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (isWaiting()) event.preventDefault()
    }
    window.addEventListener("beforeunload", beforeUnload)
    return () => {
      document.removeEventListener("keydown", keydown)
      window.removeEventListener("beforeunload", beforeUnload)
    }
  }, [])

  // Going somewhere from the sidebar puts the composer away: an empty one
  // closes, one with something in it waits as a draft to resume.
  const navigation: MailNavigation = {
    accounts: list,
    // A disconnected mailbox can't stay selected.
    accountId: list.some((account) => account.id === filter) ? filter : "",
    user,
    sidebar,
    view,
    draftCount: drafts.data?.drafts.length ?? 0,
    // An empty composer closes as soon as it is out of view, so this is always a real draft.
    draftWaiting: compose !== null && (composeHidden || open !== null),
    composing: compose !== null && !composeHidden && open === null,
    onSelectAccount: (id) => {
      setComposeHidden(true)
      setFilter(id)
      setView("inbox")
    },
    onFilterAccount: (id) => {
      setFilter(id)
      setOpen(null)
    },
    onSelectDrafts: () => {
      setComposeHidden(true)
      setFilter("")
      setView("drafts")
    },
    onSelectParcels: () => {
      setComposeHidden(true)
      setFilter("")
      setOpen(null)
      setView("parcels")
    },
    onSelectInvoices: () => {
      setComposeHidden(true)
      setFilter("")
      setOpen(null)
      setView("invoices")
    },
    onSelectSnoozed: () => {
      setComposeHidden(true)
      setFilter("")
      setOpen(null)
      setView("snoozed")
    },
    onSelectScheduled: () => {
      setComposeHidden(true)
      setFilter("")
      setOpen(null)
      setView("scheduled")
    },
    onSelectScreener: () => {
      setComposeHidden(true)
      setFilter("")
      setOpen(null)
      setView("screener")
    },
    // Tidy up keeps the chosen mailbox: tidying one at a time is common.
    onSelectSenders: () => {
      setComposeHidden(true)
      setOpen(null)
      setView("senders")
    },
    onSelectFolder: (folder) => {
      setComposeHidden(true)
      setFilter("")
      setOpen(null)
      setView(folder)
    },
    onCompose: () => {
      if (!hasActive) return
      // "Resume draft" brings back the one out of view; otherwise this starts a new one.
      if (compose && (composeHidden || open !== null)) {
        setOpen(null)
        setComposeHidden(false)
      } else startCompose(null)
    },
    onSettings: () => openSettings(),
    onAddMailbox: () => openSettings("mailboxes"),
    editingSidebar,
    // Arranged in place: the settings make way, and a collapsed sidebar opens for it.
    onCustomizeSidebar: () => {
      setSettingsOpen(false)
      if (sidebar.collapsed) sidebar.toggle()
      setEditingSidebar(true)
    },
    onDoneEditingSidebar: () => setEditingSidebar(false),
    onSearch: () => shellSearch?.open(),
    onShortcuts: () => setShortcutsOpen(true),
  }

  useMailSearchCommands(navigation)

  return (
    <div className={cn("workspace-shell mail-shell max-lg:grid-cols-[minmax(0,1fr)]!", sidebar.collapsed && "sidebar-collapsed")}>
      <Sidebar {...navigation} />
      <main className="flex min-h-0 min-w-0">
        <InboxPage
          navigation={navigation}
          syncStatus={syncStatus}
          syncFetched={syncFetched}
          loadingAccounts={accounts.isPending}
          open={open}
          onOpen={setOpen}
          compose={compose}
          composeHidden={composeHidden}
          composeDraftId={composeDraftId}
          drafts={drafts}
          onOpenDraft={startCompose}
          onDeleteDraft={removeDraft}
          discardRequest={discardRequest}
          onComposeDraftChange={setComposeDraftId}
          onHideCompose={hideCompose}
          onShowCompose={showCompose}
          onCloseCompose={closeCompose}
        />
      </main>
      <MailSettings
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        page={settingsPage}
        user={user}
      />
      <ShortcutsSpotlight
        open={shortcutsOpen}
        onOpenChange={setShortcutsOpen}
        onCompose={navigation.onCompose}
        onSearch={() => shellSearch?.open()}
        onSettings={() => openSettings()}
        onCustomize={() => openSettings("shortcuts")}
      />
    </div>
  )
}

/** The signed-in app; without a session the route falls through and the shell signs in. */
export function Root() {
  const { data, isPending, error: sessionError } = authClient.useSession()
  const location = useLocation()
  if (isPending) return <MailLoading />
  // Signed out elsewhere (on the account site, say): nothing of the last user stays here.
  if (!data && !sessionError) forgetSignedOutUser()
  if (data)
    return (
      <AccessGate
        user={data.user}
        settings={<MailSettings sharedOnly open={false} onOpenChange={() => {}} user={data.user} />}
      >
        <WithCachedMail userId={data.user.id}>
          <MailApp user={data.user} />
        </WithCachedMail>
      </AccessGate>
    )
  // Better Auth reports a failed verification link here; "session" is a mailbox connect error.
  const error = new URLSearchParams(location.search).get("error")
  const verificationFailed = error && error !== "session"
  return <Navigate replace to={verificationFailed ? `/login?error=${encodeURIComponent(error)}` : "/login"} />
}
