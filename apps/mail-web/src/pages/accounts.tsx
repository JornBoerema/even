import { appUrl, isDesktop } from "@even/auth/client"
import { useEffect, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@even/ui/components/alert-dialog"
import { Button } from "@even/ui/components/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@even/ui/components/dialog"
import { Input } from "@even/ui/components/input"
import { Label } from "@even/ui/components/label"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@even/ui/components/select"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@even/ui/components/dropdown-menu"
import { SettingsRow, SettingsSection } from "@even/ui/components/settings-dialog"
import { cn } from "@even/ui/lib/utils"
import { ViewIcon, ViewOffSlashIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import type {
  ConnectErrorCode,
  InboxSummary,
  MailAccountView,
  MailProviderId,
} from "@even/mail-core/types"
import { ACCOUNT_COLORS, AccountDot } from "@/components/account-dot"
import { useI18n } from "@/i18n"
import { api, ApiError, errorText } from "@/lib/api"
import { ACCOUNTS_KEY, MESSAGES_KEY, UNREAD_KEY, useAccounts } from "@/lib/mail"

const PROVIDER_NAMES: Record<MailProviderId, string> = { gmail: "Gmail", outlook: "Outlook" }

/** Shows the outcome of the OAuth redirect once, then cleans the URL. */
function useConnectResult() {
  const { t } = useI18n()
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const code = params.get("error")
    if (!code && !params.has("connected")) return
    if (params.has("connected")) toast.success(t.accounts.connected)
    else toast.error(t.connectErrors[code as ConnectErrorCode] ?? t.connectErrors.failed)
    window.history.replaceState(null, "", window.location.pathname)
  }, [t])
}

function useConnect() {
  return useMutation({
    // `shared` is the address of a mailbox shared with whoever signs in.
    mutationFn: async ({ provider, shared }: { provider: MailProviderId; shared?: string }) => {
      // The provider sends the browser back with a cookie session, which the
      // desktop app doesn't have, so mailboxes are connected on the web.
      if (isDesktop()) return { url: appUrl("mail", "/?settings=mailboxes"), external: true }
      return api<{ url: string }>(`/api/mail/connect/${provider}`, {
        method: "POST",
        ...(shared && { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ shared }) }),
      })
    },
    onSuccess: ({ url, external }: { url: string; external?: boolean }) =>
      external ? window.open(url, "_blank") : window.location.assign(url),
    onError: (error) => toast.error(errorText(error)),
  })
}

function InboxLine({ id }: { id: string }) {
  const t = useI18n().t.accounts
  const queryClient = useQueryClient()
  const inbox = useQuery({
    queryKey: ["mail-inbox", id],
    queryFn: () => api<InboxSummary>(`/api/mail/accounts/${id}/inbox`),
    retry: false,
  })
  const lostAccess = inbox.error instanceof ApiError && inbox.error.status === 409
  useEffect(() => {
    if (lostAccess) void queryClient.invalidateQueries({ queryKey: ACCOUNTS_KEY })
  }, [lostAccess, queryClient])

  if (inbox.isPending) return <>{t.inboxLoading}</>
  if (inbox.isError) return <>{t.inboxFailed}</>
  return <>{t.inbox(inbox.data.total, inbox.data.unread)}</>
}

function ColorPicker({ account }: { account: MailAccountView }) {
  const t = useI18n().t.accounts
  const queryClient = useQueryClient()
  const change = useMutation({
    mutationFn: (color: number) =>
      api(`/api/mail/accounts/${account.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ color }),
      }),
    onMutate: (color) => {
      queryClient.setQueryData<{ accounts: MailAccountView[] }>(
        ACCOUNTS_KEY,
        (data) =>
          data && {
            accounts: data.accounts.map((item) => (item.id === account.id ? { ...item, color } : item)),
          }
      )
    },
    onError: (error) => toast.error(errorText(error)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ACCOUNTS_KEY }),
  })

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="icon-sm" variant="outline" aria-label={t.color(account.email)}>
          <AccountDot color={account.color} className="size-3" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="grid min-w-0 grid-cols-4 gap-1 p-1.5">
        {ACCOUNT_COLORS.map((_, color) => (
          <DropdownMenuItem
            key={color}
            className="size-8 justify-center p-0"
            aria-label={t.colorName(color)}
            aria-current={color === account.color ? "true" : undefined}
            onSelect={() => change.mutate(color)}
          >
            <AccountDot
              color={color}
              className={cn(
                "size-3.5",
                color === account.color && "ring-2 ring-foreground ring-offset-2 ring-offset-popover"
              )}
            />
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Takes a mailbox out of the sidebar, the inbox and the counts without disconnecting it. */
function HideButton({ account }: { account: MailAccountView }) {
  const t = useI18n().t.accounts
  const queryClient = useQueryClient()
  const change = useMutation({
    mutationFn: (hidden: boolean) =>
      api(`/api/mail/accounts/${account.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hidden }),
      }),
    onMutate: (hidden) => {
      queryClient.setQueryData<{ accounts: MailAccountView[] }>(
        ACCOUNTS_KEY,
        (data) =>
          data && {
            accounts: data.accounts.map((item) => (item.id === account.id ? { ...item, hidden } : item)),
          }
      )
    },
    onError: (error) => toast.error(errorText(error)),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ACCOUNTS_KEY })
      void queryClient.invalidateQueries({ queryKey: MESSAGES_KEY })
      void queryClient.invalidateQueries({ queryKey: UNREAD_KEY })
    },
  })
  const label = account.hidden ? t.show(account.email) : t.hide(account.email)
  return (
    <Button
      size="icon-sm"
      variant="outline"
      aria-label={label}
      title={label}
      aria-pressed={account.hidden}
      disabled={change.isPending}
      onClick={() => change.mutate(!account.hidden)}
    >
      <HugeiconsIcon
        icon={account.hidden ? ViewOffSlashIcon : ViewIcon}
        strokeWidth={1.75}
        aria-hidden="true"
        className="size-4"
      />
    </Button>
  )
}

function AccountRow({ account, parent }: { account: MailAccountView; parent?: MailAccountView }) {
  const t = useI18n().t.accounts
  const queryClient = useQueryClient()
  const connect = useConnect()
  const [confirming, setConfirming] = useState(false)
  const disconnect = useMutation({
    mutationFn: () => api(`/api/mail/accounts/${account.id}`, { method: "DELETE" }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ACCOUNTS_KEY })
      void queryClient.invalidateQueries({ queryKey: MESSAGES_KEY })
    },
    onError: (error) => toast.error(errorText(error)),
  })
  const active = account.status === "active"
  const kind =
    account.kind === "shared" ? t.kindShared : account.kind === "split" && parent ? t.splitOf(parent.email) : null

  return (
    <SettingsRow
      title={account.email}
      description={
        <>
          {PROVIDER_NAMES[account.provider]} · {kind && <>{kind} · </>}
          {account.hidden && <>{t.hiddenLabel} · </>}
          {active ? <InboxLine id={account.id} /> : t.reconnectNeeded}
        </>
      }
    >
      {!active && (
        <Button
          size="sm"
          disabled={connect.isPending}
          // A split-off address comes back with its mailbox; a shared one is asked for by its address.
          onClick={() =>
            connect.mutate({
              provider: account.provider,
              ...(account.kind === "shared" && { shared: account.email }),
            })
          }
        >
          {t.reconnect}
        </Button>
      )}
      <HideButton account={account} />
      <ColorPicker account={account} />
      <Button size="sm" variant="outline" disabled={disconnect.isPending} onClick={() => setConfirming(true)}>
        {t.disconnect}
      </Button>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t.confirmTitle(account.email)}</AlertDialogTitle>
            <AlertDialogDescription>{account.kind === "split" ? t.confirmBodySplit : t.confirmBody}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t.cancel}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => disconnect.mutate()}>
              {t.disconnect}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsRow>
  )
}

type GmailAccess = { access: boolean; requested: boolean }
const GMAIL_ACCESS_KEY = ["mail-access", "gmail"]

/** Gmail takes an invitation for now; whoever has none can ask for one here. */
function GmailRow({ connecting, onConnect }: { connecting: boolean; onConnect: () => void }) {
  const t = useI18n().t.accounts
  const queryClient = useQueryClient()
  const check = useQuery({ queryKey: GMAIL_ACCESS_KEY, queryFn: () => api<GmailAccess>("/api/access/gmail") })
  const ask = useMutation({
    mutationFn: () => api<GmailAccess>("/api/access/gmail/request", { method: "POST" }),
    onSuccess: (data) => queryClient.setQueryData(GMAIL_ACCESS_KEY, data),
    onError: (error) => toast.error(errorText(error)),
  })
  // Unknown (still loading, or the check failed): offer to connect; the API refuses outsiders itself.
  const locked = check.data?.access === false
  const asked = locked && check.data?.requested

  return (
    <SettingsRow
      title={PROVIDER_NAMES.gmail}
      description={locked ? (asked ? t.gmailAskedHelp : t.gmailInviteOnly) : undefined}
    >
      {locked ? (
        <Button size="sm" variant="outline" disabled={asked || ask.isPending} onClick={() => ask.mutate()}>
          {asked ? t.gmailAsked : t.gmailAsk}
        </Button>
      ) : (
        <Button size="sm" variant="outline" disabled={connecting} onClick={onConnect}>
          {t.connect}
        </Button>
      )}
    </SettingsRow>
  )
}

/** For organizations where only the IT admin may approve an app: a link to send them. */
function AdminConsentRow() {
  const t = useI18n().t.accounts
  const copy = useMutation({
    mutationFn: async () => {
      const { url } = await api<{ url: string | null }>("/api/mail/outlook/admin-consent")
      if (!url) throw new Error(t.adminCopyFailed)
      await navigator.clipboard.writeText(url).catch(() => {
        throw new Error(t.adminCopyFailed)
      })
    },
    onSuccess: () => toast.success(t.adminCopied),
    onError: (error) => toast.error(errorText(error)),
  })
  return (
    <SettingsRow title={t.adminTitle} description={t.adminHelp}>
      <Button size="sm" variant="outline" disabled={copy.isPending} onClick={() => copy.mutate()}>
        {t.adminCopy}
      </Button>
    </SettingsRow>
  )
}

/** A mailbox shared with the person, such as info@: they sign in as themselves and name it. */
function SharedMailboxRow({ connect }: { connect: ReturnType<typeof useConnect> }) {
  const t = useI18n().t.accounts
  const [open, setOpen] = useState(false)
  const [address, setAddress] = useState("")
  return (
    <SettingsRow title={t.sharedTitle} description={t.sharedHelp}>
      <Button size="sm" variant="outline" disabled={connect.isPending} onClick={() => setOpen(true)}>
        {t.sharedAdd}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogTitle>{t.sharedDialogTitle}</DialogTitle>
          <DialogDescription>{t.sharedDialogBody}</DialogDescription>
          <form
            className="flex flex-col gap-4 pt-1"
            onSubmit={(event) => {
              event.preventDefault()
              if (address.trim()) connect.mutate({ provider: "outlook", shared: address.trim() })
            }}
          >
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="shared-mailbox-address">{t.address}</Label>
              <Input
                id="shared-mailbox-address"
                type="email"
                autoComplete="off"
                placeholder="info@example.com"
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                autoFocus
                required
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                {t.cancel}
              </Button>
              <Button type="submit" disabled={connect.isPending || !address.trim()}>
                {t.sharedContinue}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </SettingsRow>
  )
}

/**
 * A group, distribution list or alias has no mailbox: its mail lands in the
 * inbox of whoever is behind it. Splitting the address off shows that mail on its own.
 */
function SplitRow({ mailboxes }: { mailboxes: MailAccountView[] }) {
  const t = useI18n().t.accounts
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [address, setAddress] = useState("")
  const [chosen, setChosen] = useState<string | null>(null)
  const mailboxId = mailboxes.some((mailbox) => mailbox.id === chosen) ? chosen : mailboxes[0]?.id
  const split = useMutation({
    mutationFn: () =>
      api(`/api/mail/accounts/${mailboxId}/splits`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: address.trim() }),
      }),
    onSuccess: () => {
      toast.success(t.splitDone)
      setOpen(false)
      setAddress("")
      void queryClient.invalidateQueries({ queryKey: ACCOUNTS_KEY })
      void queryClient.invalidateQueries({ queryKey: MESSAGES_KEY })
      void queryClient.invalidateQueries({ queryKey: UNREAD_KEY })
    },
    onError: (error) => toast.error(errorText(error)),
  })
  if (!mailboxId) return null
  return (
    <SettingsRow title={t.splitTitle} description={t.splitHelp}>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        {t.splitAdd}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogTitle>{t.splitDialogTitle}</DialogTitle>
          <DialogDescription>{t.splitDialogBody}</DialogDescription>
          <form
            className="flex flex-col gap-4 pt-1"
            onSubmit={(event) => {
              event.preventDefault()
              if (address.trim()) split.mutate()
            }}
          >
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="split-address">{t.address}</Label>
              <Input
                id="split-address"
                type="email"
                autoComplete="off"
                placeholder="info@example.com"
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                autoFocus
                required
              />
            </div>
            {mailboxes.length > 1 && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="split-mailbox">{t.splitMailbox}</Label>
                <Select value={mailboxId} onValueChange={setChosen}>
                  <SelectTrigger id="split-mailbox" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {mailboxes.map((mailbox) => (
                        <SelectItem key={mailbox.id} value={mailbox.id}>
                          {mailbox.email}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </div>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                {t.cancel}
              </Button>
              <Button type="submit" disabled={split.isPending || !address.trim()}>
                {t.splitAdd}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </SettingsRow>
  )
}

export function AccountsPage() {
  const t = useI18n().t.accounts
  useConnectResult()
  const connect = useConnect()
  const accounts = useAccounts()
  const list = accounts.data?.accounts ?? []

  return (
    <>
      <SettingsSection title={t.title}>
        {accounts.isError && <SettingsRow title={t.loadFailed} destructive />}
        {accounts.isSuccess && list.length === 0 && <SettingsRow title={t.empty} />}
        {list.map((account) => (
          <AccountRow
            key={account.id}
            account={account}
            parent={list.find((other) => other.id === account.parentId)}
          />
        ))}
      </SettingsSection>
      <SettingsSection title={t.connectTitle} description={t.connectHelp}>
        <SettingsRow title={PROVIDER_NAMES.outlook}>
          <Button
            size="sm"
            variant="outline"
            disabled={connect.isPending}
            onClick={() => connect.mutate({ provider: "outlook" })}
          >
            {t.connect}
          </Button>
        </SettingsRow>
        <GmailRow connecting={connect.isPending} onConnect={() => connect.mutate({ provider: "gmail" })} />
        <SharedMailboxRow connect={connect} />
        <SplitRow mailboxes={list.filter((account) => account.kind !== "split" && account.status === "active")} />
        <AdminConsentRow />
      </SettingsSection>
    </>
  )
}
