import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import {
  Copy01Icon,
  Mail01Icon,
  SentIcon,
  Tick02Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import type { MailAccountView, MailSignature } from "@even/mail-core/types"
import { useAppSwitcher } from "@even/ui/components/app-switcher"
import { Button } from "@even/ui/components/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@even/ui/components/select"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@even/ui/components/tooltip"
import { sanitizeEmail } from "@even/ui/lib/email-html"
import { cn } from "@even/ui/lib/utils"
import { useI18n } from "@/i18n"
import { api, errorText } from "@/lib/api"
import { updateWidget, type WidgetOf } from "@/lib/chats"

type Address = { name: string | null; email: string }

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/

const formatAddresses = (list: Address[]) =>
  list
    .map((item) => (item.name ? `${item.name} <${item.email}>` : item.email))
    .join(", ")

/** "Anna <anna@x.nl>, piet@y.nl" → addresses, or null when one of them isn't an address. */
function parseAddresses(text: string): Address[] | null {
  const parts = text
    .split(/[,;]/)
    .map((part) => part.trim())
    .filter(Boolean)
  const list: Address[] = []
  for (const part of parts) {
    const angled = /^(.*)<([^>]+)>$/.exec(part)
    const email = (angled ? angled[2]! : part).trim()
    if (!EMAIL.test(email)) return null
    list.push({
      name: angled?.[1]?.trim().replace(/^"|"$/g, "") || null,
      email,
    })
  }
  return list
}

const escapeHtml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")

/** The text as mail HTML, like Even mailen writes it, with the mailbox's signature under it. */
function mailBody(text: string, signature: string | null) {
  const lines = text
    .trim()
    .split(/\r?\n/)
    .map(
      (line) =>
        `<p style="margin:0">${line.trim() ? escapeHtml(line) : "<br>"}</p>`
    )
    .join("")
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5">${lines}${
    signature ? `<p style="margin:0"><br></p>${signature}` : ""
  }</div>`
  const signatureText = signature
    ? new DOMParser()
        .parseFromString(signature, "text/html")
        .body.innerText.trim()
    : ""
  return {
    html,
    text: signatureText ? `${text.trim()}\n\n${signatureText}` : text.trim(),
  }
}

function useSenders() {
  return useQuery({
    queryKey: ["evi", "mail-accounts"],
    queryFn: () =>
      api<{ accounts: MailAccountView[] }>("/api/mail/accounts").then(
        (body) => body.accounts
      ),
    select: (accounts) =>
      accounts.filter(
        (account) => account.status === "active" && account.kind !== "split"
      ),
    staleTime: 5 * 60_000,
  })
}

function useSignatures() {
  return useQuery({
    queryKey: ["evi", "mail-signatures"],
    queryFn: () =>
      api<{ signatures: MailSignature[] }>("/api/mail/signatures").then(
        (body) => body.signatures
      ),
    staleTime: 5 * 60_000,
  })
}

/** A field that grows with what is written in it. */
function GrowingText({
  value,
  onChange,
  disabled,
  label,
}: {
  value: string
  onChange: (value: string) => void
  disabled: boolean
  label: string
}) {
  const field = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const element = field.current
    if (!element) return
    element.style.height = "auto"
    element.style.height = `${element.scrollHeight}px`
  }, [value])
  return (
    <textarea
      ref={field}
      aria-label={label}
      className="evi-draft-body"
      value={value}
      disabled={disabled}
      rows={3}
      onChange={(event) => onChange(event.target.value)}
    />
  )
}

/**
 * A mail Evi wrote, to change and send from the conversation. It goes out
 * through Even mailen's own send route, and only when the person presses send.
 */
export function DraftCard({
  chatId,
  draft,
}: {
  chatId: string
  draft: WidgetOf<"mail">
}) {
  const { t, locale } = useI18n()
  const client = useQueryClient()
  const openApp = useAppSwitcher()?.open
  const senders = useSenders()
  const signatures = useSignatures()
  const [accountId, setAccountId] = useState(draft.accountId)
  const [to, setTo] = useState(formatAddresses(draft.to))
  const [cc] = useState(formatAddresses(draft.cc))
  const [subject, setSubject] = useState(draft.subject)
  const [body, setBody] = useState(draft.body)
  const [busy, setBusy] = useState<"sending" | "opening" | null>(null)
  const [copied, setCopied] = useState(false)
  const sent = draft.status === "sent"
  const isReply = Boolean(draft.reply)

  const account = senders.data?.find((item) => item.id === accountId)
  const signatureId = account
    ? isReply
      ? account.signatures.replyId
      : account.signatures.newId
    : null
  const signature = useMemo(
    () =>
      signatureId
        ? (signatures.data?.find((item) => item.id === signatureId) ?? null)
        : null,
    [signatureId, signatures.data]
  )
  // The user's own signature, still cleaned like any mail HTML before it is shown here.
  const signatureHtml = useMemo(
    () => (signature ? sanitizeEmail(signature.html) : ""),
    [signature]
  )
  const recipients = parseAddresses(to)
  const ccList = parseAddresses(cc) ?? []
  const fromEmail = account?.email ?? draft.from
  const ready =
    Boolean(recipients?.length) && body.trim().length > 0 && Boolean(account)

  const fields = () => ({
    accountId,
    from: fromEmail,
    to: recipients ?? [],
    cc: ccList,
    subject: subject.trim(),
    body: body.trim(),
  })

  async function send() {
    if (!ready || busy) return
    setBusy("sending")
    try {
      const content = mailBody(body, signature?.html ?? null)
      if (draft.reply && accountId === draft.accountId)
        await api(
          `/api/mail/threads/${encodeURIComponent(draft.reply.messageId)}/reply`,
          {
            method: "POST",
            body: JSON.stringify({
              messageId: draft.reply.providerMessageId,
              to: recipients,
              cc: ccList,
              ...content,
              attachments: [],
              inline: [],
            }),
          }
        )
      else
        await api(`/api/mail/accounts/${encodeURIComponent(accountId)}/send`, {
          method: "POST",
          body: JSON.stringify({
            to: recipients,
            cc: ccList,
            bcc: [],
            subject: subject.trim(),
            ...content,
            attachments: [],
            inline: [],
          }),
        })
      await updateWidget(
        client,
        chatId,
        draft,
        { status: "sent", ...fields() },
        { sentAt: new Date().toISOString() }
      ).catch(() => {})
      toast.success(t.draft.sentToast)
    } catch (error) {
      toast.error(errorText(error))
    } finally {
      setBusy(null)
    }
  }

  /** Saved as a draft in the mailbox, then opened in Even mailen's composer to finish there. */
  async function openInMail() {
    if (!openApp || busy || !account) return
    setBusy("opening")
    try {
      const content = mailBody(body, signature?.html ?? null)
      const saved = await api<{ draftId: string }>(
        `/api/mail/accounts/${encodeURIComponent(accountId)}/drafts`,
        {
          method: "POST",
          body: JSON.stringify({
            to: recipients ?? [],
            cc: ccList,
            bcc: [],
            subject: subject.trim(),
            ...content,
            attachments: [],
            inline: [],
            draftId: null,
            attachmentsChanged: false,
            ...(draft.reply && accountId === draft.accountId
              ? { reply: { threadId: draft.reply.threadId } }
              : {}),
          }),
        }
      )
      openApp(
        "mail",
        `/?${new URLSearchParams({ draft: saved.draftId, account: accountId })}`
      )
    } catch (error) {
      toast.error(errorText(error))
    } finally {
      setBusy(null)
    }
  }

  const sentAt = draft.sentAt
    ? new Date(draft.sentAt).toLocaleTimeString(locale, {
        hour: "2-digit",
        minute: "2-digit",
      })
    : ""

  return (
    <section
      className={cn("evi-widget evi-draft", sent && "is-done")}
      aria-label={t.draft.label}
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault()
          void send()
        }
      }}
    >
      <header className="evi-widget-head">
        <span className="evi-widget-icon">
          <HugeiconsIcon
            icon={sent ? Tick02Icon : Mail01Icon}
            strokeWidth={2}
            aria-hidden="true"
          />
        </span>
        <div className="evi-widget-title">
          <strong>
            {sent
              ? t.draft.sentTitle
              : isReply
                ? t.draft.reply
                : t.draft.newMail}
          </strong>
          <span>{sent ? t.draft.sent(sentAt) : t.draft.notSent}</span>
        </div>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              className="evi-action"
              aria-label={t.message.copy}
              onClick={() => {
                void navigator.clipboard.writeText(body.trim())
                setCopied(true)
                setTimeout(() => setCopied(false), 1500)
              }}
            >
              <HugeiconsIcon
                icon={copied ? Tick02Icon : Copy01Icon}
                strokeWidth={2}
                aria-hidden="true"
              />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            {copied ? t.message.copied : t.message.copy}
          </TooltipContent>
        </Tooltip>
      </header>

      <div className="evi-widget-sheet">
        <div className="evi-draft-fields">
          <div className="evi-draft-row">
            <span>{t.draft.from}</span>
            {!sent && (senders.data?.length ?? 0) > 1 && !isReply ? (
              <Select value={accountId} onValueChange={setAccountId}>
                <SelectTrigger size="sm" className="evi-draft-select">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {senders.data?.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.email}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <p>{fromEmail}</p>
            )}
          </div>
          <label className="evi-draft-row">
            <span>{t.draft.to}</span>
            <input
              value={to}
              disabled={sent}
              onChange={(event) => setTo(event.target.value)}
              aria-invalid={recipients === null || undefined}
              spellCheck={false}
            />
          </label>
          {cc && (
            <div className="evi-draft-row">
              <span>{t.draft.cc}</span>
              <p>{cc}</p>
            </div>
          )}
          <label className="evi-draft-row">
            <span>{t.draft.subject}</span>
            <input
              value={subject}
              disabled={sent || isReply}
              onChange={(event) => setSubject(event.target.value)}
            />
          </label>
        </div>

        <GrowingText
          value={body}
          onChange={setBody}
          disabled={sent}
          label={t.draft.body}
        />
        {signatureHtml && (
          // The mailbox's signature, as it goes under the mail; changed in Even mailen's settings.
          <div
            className="evi-draft-signature"
            title={t.draft.signature(signature!.name)}
            dangerouslySetInnerHTML={{ __html: signatureHtml }}
          />
        )}
      </div>

      {!sent && (
        <footer className="evi-widget-foot">
          {openApp && (
            <Button
              variant="ghost"
              size="sm"
              disabled={Boolean(busy) || !account}
              onClick={() => void openInMail()}
            >
              {busy === "opening" ? t.draft.opening : t.draft.openInMail}
            </Button>
          )}
          <Button
            size="sm"
            disabled={!ready || Boolean(busy)}
            onClick={() => void send()}
          >
            <HugeiconsIcon icon={SentIcon} strokeWidth={2} aria-hidden="true" />
            {busy === "sending" ? t.draft.sending : t.draft.send}
          </Button>
        </footer>
      )}
    </section>
  )
}
