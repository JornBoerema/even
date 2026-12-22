import { EviIcon, EviMark } from "@even/ui/components/evi"
import { useEffect, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import type { MailAccountView } from "@even/mail-core/types"
import { isDesktop } from "@even/auth/client"
import { AboutSettings, useAboutPage } from "@even/ui/components/desktop-app"
import {
  KeyboardIcon,
  Mail01Icon,
  Notification03Icon,
  PaintBoardIcon,
  PuzzleIcon,
  Plug01Icon,
  SecurityCheckIcon,
  SignatureIcon,
  UserCircleIcon,
  UserQuestion01Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { LANGUAGE_NAMES, LANGUAGES } from "@even/i18n"
import type { LanguagePreference } from "@even/i18n/react"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@even/ui/components/select"
import { DesktopSettingsPages, useDesktopSettings } from "@even/ui/components/desktop-settings"
import { TODO_ON } from "@even/ui/lib/switches"
import {
  SettingsDialog,
  SettingsRow,
  SettingsRowSkeleton,
  SettingsSection,
  type SettingsPage,
} from "@even/ui/components/settings-dialog"
import { useEviMailboxes, useSetEviMailbox, type EviMailbox } from "@/lib/evi-index"
import { Button } from "@even/ui/components/button"
import { ShortcutSettings } from "@even/ui/components/shortcut-settings"
import { Switch } from "@even/ui/components/switch"
import { useTheme, type Theme } from "@even/ui/lib/theme"
import { AccountDot } from "@/components/account-dot"
import { useI18n } from "@/i18n"
import { api, errorText } from "@/lib/api"
import { ACCOUNTS_KEY, MESSAGES_KEY, SCREENER_KEY, UNREAD_KEY, useAccounts } from "@/lib/mail"
import { useScreenerDecision, useScreenerRules } from "@/lib/screener"
import { notificationsSupported } from "@/lib/notifications"
import {
  setAlwaysShowImages,
  setNotifyNewMail,
  setAiWriting,
  setFindCodes,
  setSummaries,
  setReplySuggestions,
  useReplySuggestions,
  useAlwaysShowImages,
  useAiWriting,
  useFindCodes,
  useNotifyNewMail,
  useSummaries,
  setParcels,
  setInvoices,
  setTodos,
  setPins,
  setSenders,
  setScreener,
  useScreener,
  setUnsubscribe,
  useParcels,
  useInvoices,
  useTodos,
  usePins,
  useSenders,
  useUnsubscribe,
} from "@/lib/preferences"
import { AccountSettings } from "@/components/account-settings"
import { ConnectionSettings } from "@/components/connection-settings"
import { SignatureSettings } from "@/components/signature-settings"
import { AccountsPage } from "@/pages/accounts"

function AppearanceSettings() {
  const { theme, setTheme } = useTheme()
  const { t, preference, setPreference } = useI18n()
  const s = t.appearance
  return (
    <SettingsSection title={s.theme} description={s.deviceOnly}>
      <SettingsRow title={s.colorScheme} htmlFor="theme-select" description={s.colorSchemeHelp}>
        <Select value={theme} onValueChange={(value) => setTheme(value as Theme)}>
          <SelectTrigger id="theme-select" className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            <SelectGroup>
              <SelectItem value="light">{s.light}</SelectItem>
              <SelectItem value="dark">{s.dark}</SelectItem>
              <SelectItem value="system">{s.system}</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      </SettingsRow>
      <SettingsRow title={s.language} htmlFor="language-select" description={s.languageHelp}>
        <Select value={preference} onValueChange={(value) => setPreference(value as LanguagePreference)}>
          <SelectTrigger id="language-select" className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            <SelectGroup>
              <SelectItem value="auto">{s.automatic}</SelectItem>
              {LANGUAGES.map((language) => (
                <SelectItem key={language} value={language} lang={language}>
                  {LANGUAGE_NAMES[language]}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </SettingsRow>
    </SettingsSection>
  )
}

function NotificationSettings() {
  const t = useI18n().t.notifications
  const enabled = useNotifyNewMail()
  const supported = notificationsSupported()
  const [permission, setPermission] = useState(() => (supported ? Notification.permission : "denied"))
  // The desktop app asks the system for its permission, which takes a moment.
  useEffect(() => {
    if (!supported || !isDesktop()) return
    const timer = window.setTimeout(() => setPermission(Notification.permission), 500)
    return () => window.clearTimeout(timer)
  }, [supported])
  const blocked = permission === "denied"
  const desktop = isDesktop()
  return (
    <SettingsSection title={t.title} description={desktop ? t.desktop.deviceOnly : t.deviceOnly}>
      <SettingsRow
        title={t.toggle}
        htmlFor="notify-new-mail"
        description={
          !supported ? t.unsupported : blocked ? (desktop ? t.desktop.blocked : t.blocked) : desktop ? t.desktop.toggleHelp : t.toggleHelp
        }
      >
        <Switch
          id="notify-new-mail"
          checked={enabled && permission === "granted"}
          disabled={!supported || blocked}
          onCheckedChange={async (on) => {
            if (!on) return setNotifyNewMail(false)
            // The browser only asks after a click, which this is.
            const answer = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission
            setPermission(answer)
            setNotifyNewMail(answer === "granted")
          }}
        />
      </SettingsRow>
    </SettingsSection>
  )
}

/** Which mailboxes notify at all: kept on the account, so the phone listens too. */
function MailboxNotificationSettings() {
  const t = useI18n().t.notifications
  // A hidden mailbox never rings, so it has no switch here.
  const accounts = useAccounts().data?.accounts.filter((account) => !account.hidden) ?? []
  const queryClient = useQueryClient()
  const change = useMutation({
    mutationFn: ({ id, notify }: { id: string; notify: boolean }) =>
      api(`/api/mail/accounts/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notify }),
      }),
    onMutate: ({ id, notify }) => {
      queryClient.setQueryData<{ accounts: MailAccountView[] }>(
        ACCOUNTS_KEY,
        (data) => data && { accounts: data.accounts.map((item) => (item.id === id ? { ...item, notify } : item)) }
      )
    },
    onError: (error) => toast.error(errorText(error)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ACCOUNTS_KEY }),
  })
  if (accounts.length === 0) return null
  return (
    <SettingsSection title={t.mailboxesTitle} description={t.mailboxesHelp}>
      {accounts.map((account) => (
        <SettingsRow
          key={account.id}
          title={
            <span className="flex min-w-0 items-center gap-2">
              <AccountDot color={account.color} />
              <span className="truncate">{account.email}</span>
            </span>
          }
          htmlFor={`notify-${account.id}`}
        >
          <Switch
            id={`notify-${account.id}`}
            aria-label={t.mailboxToggle(account.email)}
            checked={account.notify}
            onCheckedChange={(notify) => change.mutate({ id: account.id, notify })}
          />
        </SettingsRow>
      ))}
    </SettingsSection>
  )
}

/** Extras that can each be turned off, like Parcels. */
function FeatureSettings() {
  const t = useI18n().t.features
  const parcels = useParcels()
  const unsubscribe = useUnsubscribe()
  const senders = useSenders()
  const invoices = useInvoices()
  const todos = useTodos()
  const pins = usePins()
  return (
    <SettingsSection title={t.title} description={t.description}>
      <SettingsRow title={t.parcels} htmlFor="mail-parcels" description={t.parcelsHelp}>
        <Switch id="mail-parcels" checked={parcels} onCheckedChange={setParcels} />
      </SettingsRow>
      <SettingsRow title={t.invoices} htmlFor="mail-invoices" description={t.invoicesHelp}>
        <Switch id="mail-invoices" checked={invoices} onCheckedChange={setInvoices} />
      </SettingsRow>
      <SettingsRow title={t.pins} htmlFor="mail-pins" description={t.pinsHelp}>
        <Switch id="mail-pins" checked={pins} onCheckedChange={setPins} />
      </SettingsRow>
      {TODO_ON && (
        <SettingsRow title={t.todos} htmlFor="mail-todos" description={t.todosHelp}>
          <Switch id="mail-todos" checked={todos} onCheckedChange={setTodos} />
        </SettingsRow>
      )}
      <SettingsRow title={t.senders} htmlFor="mail-senders" description={t.sendersHelp}>
        <Switch id="mail-senders" checked={senders} onCheckedChange={setSenders} />
      </SettingsRow>
      <SettingsRow title={t.unsubscribe} htmlFor="mail-unsubscribe" description={t.unsubscribeHelp}>
        <Switch id="mail-unsubscribe" checked={unsubscribe} onCheckedChange={setUnsubscribe} />
      </SettingsRow>
    </SettingsSection>
  )
}

/**
 * The screener: on or off, and everyone decided on so far, each with a way to
 * take the decision back.
 */
function ScreenerSettings() {
  const t = useI18n().t.screener
  const queryClient = useQueryClient()
  const screener = useScreener()
  const rules = useScreenerRules(screener).data?.rules ?? []
  const decide = useScreenerDecision()
  const toggle = (enabled: boolean) =>
    void setScreener(enabled)
      .catch(() => undefined)
      // The inbox and its count change with it.
      .finally(() => {
        for (const queryKey of [MESSAGES_KEY, UNREAD_KEY, SCREENER_KEY]) void queryClient.invalidateQueries({ queryKey })
      })
  const group = (decision: "allowed" | "blocked") => rules.filter((rule) => rule.decision === decision)
  return (
    <>
      <SettingsSection title={t.title} description={t.settingsDescription}>
        <SettingsRow title={t.enable} htmlFor="mail-screener" description={t.enableHelp}>
          <Switch id="mail-screener" checked={screener} onCheckedChange={toggle} />
        </SettingsRow>
      </SettingsSection>
      {screener &&
        (["blocked", "allowed"] as const).map(
          (decision) =>
            group(decision).length > 0 && (
              <SettingsSection
                key={decision}
                title={decision === "blocked" ? t.blockedTitle : t.allowedTitle}
                description={decision === "blocked" ? t.blockedHelp : t.allowedHelp}
              >
                {group(decision).map((rule) => (
                  <SettingsRow key={rule.email} title={rule.email}>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => decide.mutate({ sender: { email: rule.email, name: null }, decision: "forget" })}
                    >
                      {decision === "blocked" ? t.unblock : t.forget}
                    </Button>
                  </SettingsRow>
                ))}
              </SettingsSection>
            )
        )}
    </>
  )
}

function PrivacySettings() {
  const t = useI18n().t.privacy
  const alwaysShow = useAlwaysShowImages()
  return (
    <SettingsSection title={t.images} description={t.saved}>
      <SettingsRow title={t.alwaysShow} htmlFor="always-show-images" description={t.alwaysShowHelp}>
        <Switch id="always-show-images" checked={alwaysShow} onCheckedChange={setAlwaysShowImages} />
      </SettingsRow>
    </SettingsSection>
  )
}

/** How far Evi got reading a mailbox it may read. */
function readingState(mailbox: EviMailbox, t: { reading: (percent: number) => string; read: (count: string) => string }, locale: string) {
  if (mailbox.total > 0 && mailbox.indexed < mailbox.total)
    return t.reading(Math.min(99, Math.floor((mailbox.indexed / mailbox.total) * 100)))
  return t.read(new Intl.NumberFormat(locale).format(mailbox.indexed))
}

/** Per mailbox: may Evi read it to answer questions about it. */
function EviMailboxes() {
  const { t: strings, locale } = useI18n()
  const t = strings.ai
  const mailboxes = useEviMailboxes()
  const setMailbox = useSetEviMailbox()
  if (mailboxes.data?.length === 0) return null
  return (
    <SettingsSection title={t.readTitle} description={t.readIntro}>
      {mailboxes.isPending ? (
        <SettingsRowSkeleton />
      ) : (
        mailboxes.data?.map((mailbox) => {
          const id = `evi-read-${mailbox.accountId}`
          return (
            <SettingsRow
              key={mailbox.accountId}
              title={mailbox.email}
              htmlFor={id}
              description={mailbox.enabled ? readingState(mailbox, t, locale) : t.readOff}
            >
              <Switch
                id={id}
                checked={mailbox.enabled}
                onCheckedChange={(enabled) => setMailbox.mutate({ accountId: mailbox.accountId, enabled })}
              />
            </SettingsRow>
          )
        })
      )}
    </SettingsSection>
  )
}

function AiSettings() {
  const t = useI18n().t.ai
  const summaries = useSummaries()
  const codes = useFindCodes()
  const writing = useAiWriting()
  const replies = useReplySuggestions()
  return (
    <>
      <div className="flex items-center gap-3 px-1">
        <EviMark className="size-10 shrink-0" />
        <p className="text-sm text-pretty text-muted-foreground">{t.intro}</p>
      </div>
      <SettingsSection title={t.title} description={t.saved}>
        <SettingsRow title={t.summaries} htmlFor="mail-summaries" description={t.summariesHelp}>
          <Switch id="mail-summaries" checked={summaries} onCheckedChange={setSummaries} />
        </SettingsRow>
        <SettingsRow title={t.replies} htmlFor="mail-reply-suggestions" description={t.repliesHelp}>
          <Switch id="mail-reply-suggestions" checked={replies} onCheckedChange={setReplySuggestions} />
        </SettingsRow>
        <SettingsRow title={t.writing} htmlFor="mail-ai-writing" description={t.writingHelp}>
          <Switch id="mail-ai-writing" checked={writing} onCheckedChange={setAiWriting} />
        </SettingsRow>
        <SettingsRow title={t.codes} htmlFor="mail-codes" description={t.codesHelp}>
          <Switch id="mail-codes" checked={codes} onCheckedChange={setFindCodes} />
        </SettingsRow>
      </SettingsSection>
      <EviMailboxes />
    </>
  )
}

/** The page a link back into the app asks for, such as after confirming a new email. */
/** The first page, unless a connect flow just returned here: then its result, under its page. */
/** The settings page a link asks for: after connecting a mailbox or a service, or from an e-mail. */
export function linkedSettingsPage() {
  const params = new URLSearchParams(window.location.search)
  if (params.get("settings") === "account") return "account"
  if (params.get("settings") === "connections") return "connections"
  return params.has("connected") || params.has("error") ? "mailboxes" : "account"
}

export function MailSettings({
  open,
  onOpenChange,
  page: initialPage,
  user,
  sharedOnly = false,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The page to open at; otherwise the one a link asks for, or the first. */
  page?: string
  user: { name: string; email: string }
  /**
   * Only the pages every app shares (account, appearance, about): for someone who
   * can't use Even mailen yet. In the desktop app and the web shell those pages come
   * from mail, so without them the settings would have no account page at all.
   */
  sharedOnly?: boolean
}) {
  const { t: strings, language } = useI18n()
  const t = strings.shell
  const [page, setPage] = useState(linkedSettingsPage)
  // Every time the settings open, they start at the page asked for, or the first.
  useEffect(() => {
    if (open) setPage(initialPage ?? linkedSettingsPage())
  }, [open, initialPage])
  const about = useAboutPage()
  const desktop = useDesktopSettings("mail")
  // As in Even doen: the account first, then what belongs to this app.
  const allPages: SettingsPage[] = [
    {
      id: "account",
      label: t.accountPage,
      icon: <HugeiconsIcon icon={UserCircleIcon} strokeWidth={1.75} aria-hidden="true" />,
    },
    {
      id: "appearance",
      label: t.appearance,
      icon: <HugeiconsIcon icon={PaintBoardIcon} strokeWidth={1.75} aria-hidden="true" />,
    },
    // Every app's shortcuts on one page, with the account: they are the person's, not one app's.
    {
      id: "shortcuts",
      label: strings.shortcuts.title,
      icon: <HugeiconsIcon icon={KeyboardIcon} strokeWidth={1.75} aria-hidden="true" />,
      keywords: ["sneltoetsen", "toetsen", "toetsenbord", "shortcuts", "keyboard", "keys", "hotkeys"],
    },
    {
      id: "mailboxes",
      label: t.mailboxes,
      group: t.mailGroup,
      icon: <HugeiconsIcon icon={Mail01Icon} strokeWidth={1.75} aria-hidden="true" />,
    },
    {
      id: "signatures",
      label: t.signatures,
      group: t.mailGroup,
      icon: <HugeiconsIcon icon={SignatureIcon} strokeWidth={1.75} aria-hidden="true" />,
    },
    {
      id: "notifications",
      label: t.notifications,
      group: t.mailGroup,
      icon: <HugeiconsIcon icon={Notification03Icon} strokeWidth={1.75} aria-hidden="true" />,
    },
    // In the shell, under Evi with Evi's other pages: what Evi does in mail.
    desktop
      ? {
          id: "ai",
          label: t.aiInMail,
          group: t.mailGroup,
          under: "evi",
          icon: <HugeiconsIcon icon={Mail01Icon} strokeWidth={1.75} aria-hidden="true" />,
          keywords: ["evi", "ai", "samenvatting", "summary"],
        }
      : {
          id: "ai",
          label: t.ai,
          group: t.mailGroup,
          icon: <EviIcon aria-hidden="true" />,
        },
    {
      id: "features",
      label: strings.features.title,
      group: t.mailGroup,
      icon: <HugeiconsIcon icon={PuzzleIcon} strokeWidth={1.75} aria-hidden="true" />,
    },
    {
      id: "screener",
      label: strings.screener.title,
      group: t.mailGroup,
      icon: <HugeiconsIcon icon={UserQuestion01Icon} strokeWidth={1.75} aria-hidden="true" />,
    },
    {
      id: "connections",
      label: t.connections,
      // In the desktop app one page for every app's connections.
      group: desktop ? undefined : t.mailGroup,
      icon: <HugeiconsIcon icon={Plug01Icon} strokeWidth={1.75} aria-hidden="true" />,
    },
    {
      id: "privacy",
      label: t.privacy,
      group: t.mailGroup,
      icon: <HugeiconsIcon icon={SecurityCheckIcon} strokeWidth={1.75} aria-hidden="true" />,
    },
    // Only in the desktop app: its version and updates.
    ...(about ? [about] : []),
  ]
  const pages = sharedOnly ? allPages.filter((p) => ["account", "appearance", "shortcuts", "about"].includes(p.id)) : allPages
  const content = (id: string) => (
    <>
      {id === "account" && <AccountSettings user={user} />}
      {id === "mailboxes" && <AccountsPage />}
      {id === "signatures" && <SignatureSettings />}
      {id === "notifications" && (
        <>
          <NotificationSettings />
          <MailboxNotificationSettings />
        </>
      )}
      {id === "ai" && <AiSettings />}
      {id === "features" && <FeatureSettings />}
      {id === "screener" && <ScreenerSettings />}
      {id === "appearance" && <AppearanceSettings />}
      {id === "shortcuts" && <ShortcutSettings language={language} />}
      {id === "about" && <AboutSettings />}
      {id === "privacy" && <PrivacySettings />}
      {id === "connections" && <ConnectionSettings title={desktop ? "Even mailen" : undefined} />}
    </>
  )
  if (desktop) return <DesktopSettingsPages app="mail" pages={pages}>{content}</DesktopSettingsPages>
  // Standalone, someone without access has no settings to open.
  if (sharedOnly) return null
  return (
    <SettingsDialog
      open={open}
      onOpenChange={onOpenChange}
      pages={pages}
      activePage={page}
      onActivePageChange={setPage}
      labels={{
        title: t.settings,
        description: t.settingsDescription,
        search: t.searchSettings,
        noResults: t.noSettings,
        close: t.close,
      }}
    >
      {content(page)}
    </SettingsDialog>
  )
}
