import { useEffect, useState, type ReactNode } from "react"
import { useSearchParams } from "react-router"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import {
  CheckmarkCircle02Icon,
  InboxIcon,
  Loading03Icon,
  Mail01Icon,
  UserQuestion01Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { appUrl } from "@even/auth/client"
import { Alert, AlertDescription } from "@even/ui/components/alert"
import { Button } from "@even/ui/components/button"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@even/ui/components/field"
import { Input } from "@even/ui/components/input"
import { ProviderLogo } from "@even/ui/components/social-providers"
import { Textarea } from "@even/ui/components/textarea"
import { cn } from "@even/ui/lib/utils"
import { RequireSession } from "@/account/components/require-session"
import { useI18n } from "@/account/i18n"
import { api } from "@/account/lib/api"
import { authClient } from "@/account/lib/auth-client"
import { useTitle } from "@/account/lib/use-title"

type Step = "mailbox" | "screener" | "details" | "done"
type Provider = "outlook" | "gmail"
type ErrorCode = "denied" | "expired" | "session" | "missing_scope" | "admin_consent" | "failed"
type Access = { access: boolean; requested: boolean }
type Mailbox = { id: string; provider: Provider; email: string; displayName: string | null }

const ERROR_CODES: ErrorCode[] = ["denied", "expired", "session", "missing_scope", "admin_consent", "failed"]

/** Where to go once done: the page that sent people here, or the mail app. */
function target(next: string | null) {
  if (next && next.startsWith("/") && !next.startsWith("//") && next !== "/" && !next.startsWith("/welcome")) return next
  return appUrl("mail")
}

/** A plain-text signature as the HTML the mail app keeps: escaped, one line per line. */
function signatureHtml(text: string) {
  const escape = (line: string) =>
    line.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
  return text
    .trim()
    .split("\n")
    .map((line) => `<div>${escape(line) || "<br>"}</div>`)
    .join("")
}

/**
 * The first-run steps for a new account: connect a mailbox, whether new senders
 * are screened first, a name and a signature. Every step can be skipped; finishing or
 * skipping marks the account, so it opens straight in the apps from then on.
 */
export function WelcomePage() {
  const t = useI18n().t.welcome
  useTitle(t.pageTitle)
  return <RequireSession>{(session) => <Welcome name={session.user.name} />}</RequireSession>
}

function Welcome({ name }: { name: string }) {
  const { t: all } = useI18n()
  const t = all.welcome
  const [params, setParams] = useSearchParams()
  const [step, setStep] = useState<Step | null>(() => {
    const asked = params.get("step") as Step | null
    if (asked && ["mailbox", "screener", "details", "done"].includes(asked)) return asked
    // Back from the provider with a mailbox: on to the next step.
    return params.has("connected") ? "screener" : null
  })
  const [error] = useState(() => {
    const code = params.get("error") as ErrorCode | null
    return code && ERROR_CODES.includes(code) ? code : null
  })
  const [leaving, setLeaving] = useState(false)

  const mailAccess = useQuery({ queryKey: ["welcome", "access"], queryFn: () => api<Access>("/api/access/mail") })
  const mailboxes = useQuery({
    queryKey: ["welcome", "mailboxes"],
    queryFn: () => api<{ accounts: Mailbox[] }>("/api/mail/accounts").then((data) => data.accounts),
  })
  useEarlySync(mailboxes.data)

  if (mailAccess.isPending || mailboxes.isPending)
    return (
      <section className="auth-form items-center">
        <HugeiconsIcon icon={Loading03Icon} strokeWidth={2} className="size-6 animate-spin text-muted-foreground" />
      </section>
    )

  // A failed check lets them try anyway: the API refuses outsiders itself.
  const canMail = mailAccess.data?.access ?? mailAccess.isError
  const steps: Step[] = [...(canMail ? (["mailbox", "screener"] as const) : []), "details", "done"]
  const current = step && steps.includes(step) ? step : steps[0]
  const index = steps.indexOf(current)
  const accounts = mailboxes.data ?? []

  function go(next: Step) {
    setStep(next)
    // The provider's answer is shown once; going on leaves it behind.
    const back = params.get("next")
    setParams(back ? { step: next, next: back } : { step: next }, { replace: true })
  }
  const forward = () => go(steps[index + 1] ?? "done")

  async function finish() {
    setLeaving(true)
    try {
      await api("/api/onboarding/done", { method: "POST" })
    } catch {
      // Not marked: the steps come back next time, which is no worse than staying here.
    }
    window.location.assign(target(params.get("next")))
  }

  let body: ReactNode
  if (current === "mailbox") body = <MailboxStep accounts={accounts} error={error} onNext={forward} />
  else if (current === "screener") body = <ScreenerStep onNext={forward} />
  else if (current === "details")
    body = <DetailsStep name={name || accounts[0]?.displayName || ""} accounts={accounts} onNext={forward} />
  else
    body = (
      <DoneStep
        access={mailAccess.data}
        hasMailbox={accounts.length > 0}
        leaving={leaving}
        onFinish={() => void finish()}
      />
    )

  return (
    <section className="auth-form welcome">
      <div className="welcome-progress" aria-label={t.progress(index + 1, steps.length)}>
        {steps.map((item, position) => (
          <span key={item} data-state={position < index ? "done" : position === index ? "current" : "todo"} />
        ))}
      </div>
      {body}
      {current !== "done" && (
        <button type="button" className="welcome-skip" disabled={leaving} onClick={() => void finish()}>
          {t.skipAll}
        </button>
      )}
    </section>
  )
}

/**
 * Fetches a connected mailbox's mail while the remaining steps are filled in,
 * so the inbox is there when Even opens instead of starting from nothing.
 * The mail app takes over where this stops; the API lets one sync run at a time.
 */
function useEarlySync(accounts: Mailbox[] | undefined) {
  const ids = (accounts ?? []).map((account) => account.id).join(",")
  useEffect(() => {
    if (!ids) return
    let stopped = false
    async function run(id: string) {
      for (let round = 0; round < 200 && !stopped; round++) {
        const result = await api<{ done: boolean; busy: boolean; rateLimited: boolean }>(
          `/api/mail/accounts/${id}/sync`,
          { method: "POST" }
        ).catch(() => null)
        if (!result || result.done || result.rateLimited) return
        if (result.busy) await new Promise((resolve) => setTimeout(resolve, 2000))
      }
    }
    for (const id of ids.split(",")) void run(id)
    return () => {
      stopped = true
    }
  }, [ids])
}

function StepHeader({ title, description }: { title: string; description: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <h1>{title}</h1>
      <p className="text-muted-foreground">{description}</p>
    </div>
  )
}

function MailboxStep({ accounts, error, onNext }: { accounts: Mailbox[]; error: ErrorCode | null; onNext: () => void }) {
  const { t: all, locale } = useI18n()
  const t = all.welcome
  const queryClient = useQueryClient()
  const gmail = useQuery({ queryKey: ["welcome", "gmail"], queryFn: () => api<Access>("/api/access/gmail") })
  const connect = useMutation({
    mutationFn: (provider: Provider) =>
      api<{ url: string }>(`/api/mail/connect/${provider}`, {
        method: "POST",
        json: { returnTo: "welcome" },
        language: locale,
      }),
    onSuccess: ({ url }) => window.location.assign(url),
    onError: (failure) => toast.error(failure.message || all.common.noConnection),
  })
  const ask = useMutation({
    mutationFn: () => api<Access>("/api/access/gmail/request", { method: "POST", language: locale }),
    onSuccess: (data) => queryClient.setQueryData(["welcome", "gmail"], data),
    onError: (failure) => toast.error(failure.message || all.common.noConnection),
  })
  const adminLink = useMutation({
    mutationFn: () => api<{ url: string | null }>("/api/mail/outlook/admin-consent", { language: locale }),
    onSuccess: async ({ url }) => {
      if (!url) return
      await navigator.clipboard.writeText(url)
      toast.success(t.adminCopied)
    },
    onError: (failure) => toast.error(failure.message || all.common.noConnection),
  })
  // Unknown (loading or failed): offer it; the API refuses outsiders itself.
  const gmailLocked = gmail.data?.access === false
  const busy = connect.isPending || connect.isSuccess

  return (
    <>
      <StepHeader title={accounts.length ? t.mailbox.titleMore : t.mailbox.title} description={t.mailbox.description} />
      {error && (
        <Alert variant="destructive" role="alert">
          <AlertDescription className="flex flex-col items-start gap-3">
            {t.errors[error]}
            {error === "admin_consent" && (
              <Button size="sm" variant="outline" disabled={adminLink.isPending} onClick={() => adminLink.mutate()}>
                {t.adminCopy}
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}
      {accounts.length > 0 && (
        <ul className="welcome-mailboxes">
          {accounts.map((account) => (
            <li key={account.id}>
              <HugeiconsIcon icon={CheckmarkCircle02Icon} strokeWidth={1.75} className="size-4.5 text-primary" />
              <span className="truncate">{account.email}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-col gap-3">
        <Button variant="outline" disabled={busy} onClick={() => connect.mutate("outlook")}>
          <ProviderLogo provider="microsoft" />
          {t.mailbox.outlook}
        </Button>
        <Button variant="outline" disabled={busy || gmailLocked} onClick={() => connect.mutate("gmail")}>
          <ProviderLogo provider="google" />
          {t.mailbox.gmail}
        </Button>
        {gmailLocked && (
          <p className="text-sm text-muted-foreground">
            {gmail.data?.requested ? (
              t.mailbox.gmailRequested
            ) : (
              <>
                {t.mailbox.gmailInvite}{" "}
                <button
                  type="button"
                  className="form-link"
                  disabled={ask.isPending}
                  onClick={() => ask.mutate()}
                >
                  {t.mailbox.gmailAsk}
                </button>
              </>
            )}
          </p>
        )}
      </div>
      <p className="text-sm text-muted-foreground">{t.mailbox.privacy}</p>
      {accounts.length > 0 ? (
        <Button onClick={onNext}>{all.welcome.next}</Button>
      ) : (
        <Button variant="ghost" onClick={onNext}>
          {t.mailbox.later}
        </Button>
      )}
    </>
  )
}

/**
 * Whether mail from someone new waits in the screener first. Chosen here, the
 * screener starts now: everyone in the mailbox so far counts as known.
 */
function ScreenerStep({ onNext }: { onNext: () => void }) {
  const { t: all, locale } = useI18n()
  const t = all.welcome.screener
  const [choice, setChoice] = useState<"screen" | "all" | null>(null)
  const save = useMutation({
    mutationFn: () =>
      api("/api/mail/preferences", { method: "PATCH", json: { screener: choice === "screen" }, language: locale }),
    onSuccess: onNext,
    onError: (failure) => toast.error(failure.message || all.common.noConnection),
  })
  const options = [
    { id: "screen" as const, icon: UserQuestion01Icon, title: t.screen, description: t.screenHelp },
    { id: "all" as const, icon: InboxIcon, title: t.all, description: t.allHelp },
  ]

  return (
    <>
      <StepHeader title={t.title} description={t.description} />
      <div className="welcome-choices" role="radiogroup" aria-label={t.title}>
        {options.map((option) => (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={choice === option.id}
            className={cn("welcome-choice", choice === option.id && "is-selected")}
            onClick={() => setChoice(option.id)}
          >
            <HugeiconsIcon icon={option.icon} strokeWidth={1.75} className="size-5" />
            <span className="flex flex-col gap-0.5">
              <span className="font-medium">{option.title}</span>
              <span className="text-sm text-muted-foreground">{option.description}</span>
            </span>
          </button>
        ))}
      </div>
      <Button disabled={!choice || save.isPending} onClick={() => save.mutate()}>
        {save.isPending && (
          <HugeiconsIcon icon={Loading03Icon} strokeWidth={2} className="animate-spin" data-icon="inline-start" />
        )}
        {all.welcome.next}
      </Button>
    </>
  )
}

function DetailsStep({ name: initial, accounts, onNext }: { name: string; accounts: Mailbox[]; onNext: () => void }) {
  const { t: all, locale } = useI18n()
  const t = all.welcome.details
  const [name, setName] = useState(initial)
  const [signature, setSignature] = useState("")
  const signatures = useQuery({
    queryKey: ["welcome", "signatures"],
    queryFn: () => api<{ signatures: unknown[] }>("/api/mail/signatures").then((data) => data.signatures),
    enabled: accounts.length > 0,
  })
  // A signature only means something with a mailbox, and only the first time.
  const asksSignature = accounts.length > 0 && signatures.data?.length === 0
  const save = useMutation({
    mutationFn: async () => {
      const trimmed = name.trim()
      if (trimmed && trimmed !== initial) {
        const result = await authClient.updateUser({ name: trimmed })
        if (result.error) throw new Error(result.error.message)
      }
      if (asksSignature && signature.trim()) {
        const created = await api<{ id: string }>("/api/mail/signatures", {
          method: "POST",
          json: { name: t.signatureName, html: signatureHtml(signature) },
          language: locale,
        })
        for (const account of accounts)
          await api(`/api/mail/accounts/${account.id}`, {
            method: "PATCH",
            json: { signatureNewId: created.id, signatureReplyId: created.id },
            language: locale,
          })
      }
    },
    onSuccess: onNext,
    onError: (failure) => toast.error(failure.message || all.common.noConnection),
  })

  return (
    <>
      <StepHeader title={t.title} description={t.description} />
      <form
        className="flex flex-col gap-6"
        onSubmit={(event) => {
          event.preventDefault()
          save.mutate()
        }}
      >
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="welcome-name">{t.name}</FieldLabel>
            <Input
              id="welcome-name"
              value={name}
              autoComplete="name"
              maxLength={100}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          {asksSignature && (
            <Field>
              <FieldLabel htmlFor="welcome-signature">{t.signature}</FieldLabel>
              <Textarea
                id="welcome-signature"
                rows={4}
                value={signature}
                placeholder={t.signaturePlaceholder(name.trim() || initial)}
                onChange={(event) => setSignature(event.target.value)}
              />
              <FieldDescription>{t.signatureHelp}</FieldDescription>
            </Field>
          )}
        </FieldGroup>
        <Button type="submit" disabled={save.isPending}>
          {save.isPending && (
            <HugeiconsIcon icon={Loading03Icon} strokeWidth={2} className="animate-spin" data-icon="inline-start" />
          )}
          {all.welcome.next}
        </Button>
      </form>
    </>
  )
}

function Key({ children }: { children: ReactNode }) {
  return <kbd className="welcome-key">{children}</kbd>
}

function DoneStep({
  access,
  hasMailbox,
  leaving,
  onFinish,
}: {
  access: Access | undefined
  hasMailbox: boolean
  leaving: boolean
  onFinish: () => void
}) {
  const t = useI18n().t.welcome.done
  const canMail = access?.access ?? true
  const description = !canMail
    ? t.inviteOnly
    : hasMailbox
      ? t.syncing
      : t.noMailbox

  return (
    <>
      <HugeiconsIcon icon={canMail ? CheckmarkCircle02Icon : Mail01Icon} strokeWidth={1.75} className="size-7 text-primary" />
      <StepHeader title={t.title} description={description} />
      {canMail && hasMailbox && (
        <ul className="welcome-tips">
          <li>
            <span>
              <Key>J</Key>
              <Key>K</Key>
            </span>
            {t.tipMove}
          </li>
          <li>
            <span>
              <Key>E</Key>
            </span>
            {t.tipArchive}
          </li>
          <li>
            <span>
              <Key>B</Key>
            </span>
            {t.tipSnooze}
          </li>
          <li>
            <span>
              <Key>?</Key>
            </span>
            {t.tipAll}
          </li>
        </ul>
      )}
      <Button disabled={leaving} onClick={onFinish}>
        {leaving && <HugeiconsIcon icon={Loading03Icon} strokeWidth={2} className="animate-spin" data-icon="inline-start" />}
        {t.open}
      </Button>
    </>
  )
}
