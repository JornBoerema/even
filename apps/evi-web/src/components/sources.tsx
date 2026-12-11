import { createContext, useContext, useMemo, useState, type ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"
import { ArrowUpRight01Icon, Mail01Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useAppSwitcher } from "@even/ui/components/app-switcher"
import { Button } from "@even/ui/components/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@even/ui/components/dialog"
import { Tooltip, TooltipContent, TooltipTrigger } from "@even/ui/components/tooltip"
import { useI18n } from "@/i18n"
import { api } from "@/lib/api"
import type { ChatSource } from "@/lib/chats"
import type { MailThreadMessage } from "@even/mail-core/types"
import { ContactAvatar } from "./contact-avatar"
import { MailBody } from "./mail-body"

/** Clicking a source shows the mail here first; from there it opens in Even mailen. */
type SourcesState = { sources: ChatSource[]; open: (source: ChatSource) => void }

const SourcesContext = createContext<SourcesState>({ sources: [], open: () => {} })

/** Where a mail opens in Even mailen. */
const mailPlace = (source: ChatSource) =>
  `/?${new URLSearchParams({ open: source.messageId, account: source.accountId, subject: source.subject })}`

type MailPreview = {
  messageId: string
  subject: string
  fromName: string | null
  fromEmail: string | null
  to: string | null
  date: string
  body: string
}

/**
 * A quick look at a mail Evi pointed at. Its header comes at once from the text
 * kept for Evi; the mail itself (HTML, images) as the provider has it, shown
 * like Even mailen shows it. Until then, or if that fails, the kept text.
 */
function MailPreviewDialog({ source, onClose }: { source: ChatSource | null; onClose: () => void }) {
  const { t, locale } = useI18n()
  const openApp = useAppSwitcher()?.open
  // Kept while the dialog closes, so its content doesn't vanish mid-animation.
  const [shown, setShown] = useState(source)
  if (source && source !== shown) setShown(source)
  const id = shown?.messageId
  const preview = useQuery({
    queryKey: ["evi", "mail", id],
    queryFn: () => api<MailPreview>(`/api/evi/mail/${encodeURIComponent(id!)}`),
    enabled: Boolean(id),
    staleTime: 5 * 60_000,
    retry: false,
  })
  const full = useQuery({
    queryKey: ["evi", "mail-full", id],
    queryFn: () => api<{ message: MailThreadMessage }>(`/api/evi/mail/${encodeURIComponent(id!)}/full`).then((body) => body.message),
    enabled: Boolean(id),
    staleTime: 5 * 60_000,
    gcTime: 5 * 60_000,
    retry: false,
  })
  const message = full.data
  const when = new Date(message?.receivedAt ?? preview.data?.date ?? shown?.date ?? Date.now())
  const received = when.toLocaleString(locale, {
    day: "numeric",
    month: "short",
    // This year's mail needs no year.
    year: when.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
  const fromName = message?.from ? message.from.name : (preview.data?.fromName ?? null)
  const fromEmail = message?.from?.email ?? preview.data?.fromEmail ?? ""
  const name = fromName || fromEmail || shown?.from || ""
  const to = message?.to.length
    ? message.to.map((address) => address.name ?? address.email).join(", ")
    : (preview.data?.to?.replace(/ <[^>]+>/g, "") ?? "")
  return (
    <Dialog open={Boolean(source)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="evi-mail-dialog sm:max-w-3xl">
        <div className="evi-mail-head">
          <DialogTitle className="evi-mail-subject">{message?.subject || preview.data?.subject || shown?.subject}</DialogTitle>
          <DialogDescription asChild>
            <div className="evi-mail-sender">
              <ContactAvatar name={fromName} email={fromEmail || name} />
              <div className="evi-mail-sender-text">
                <p>
                  <strong>{name}</strong>
                  {fromName && fromEmail && <span>{fromEmail}</span>}
                </p>
                <p>
                  {to && `${t.message.mailTo.toLowerCase()} ${to} · `}
                  <time dateTime={when.toISOString()}>{received}</time>
                </p>
              </div>
            </div>
          </DialogDescription>
        </div>
        <div className="evi-mail-body">
          {message && id ? (
            <MailBody conversationId={id} message={message} />
          ) : full.isPending ? (
            <div className="evi-mail-loading" aria-label={t.shell.loading}>
              <span />
              <span />
              <span />
              <span />
            </div>
          ) : preview.data ? (
            <p className="evi-mail-text">{preview.data.body.trim()}</p>
          ) : (
            <p className="evi-mail-gone">{t.message.mailGone}</p>
          )}
        </div>
        <DialogFooter>
          {openApp && shown && (
            <Button
              onClick={() => {
                openApp("mail", mailPlace(shown))
                onClose()
              }}
            >
              {t.message.openMail}
              <HugeiconsIcon icon={ArrowUpRight01Icon} strokeWidth={2} aria-hidden="true" />
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** The mails an answer may point at, for the [n] in its text and the list under it. */
export function SourcesProvider({ sources, children }: { sources: ChatSource[] | undefined; children: ReactNode }) {
  const [previewing, setPreviewing] = useState<ChatSource | null>(null)
  const value = useMemo<SourcesState>(() => ({ sources: sources ?? [], open: setPreviewing }), [sources])
  return (
    <SourcesContext.Provider value={value}>
      {children}
      <MailPreviewDialog source={previewing} onClose={() => setPreviewing(null)} />
    </SourcesContext.Provider>
  )
}

/**
 * Turns the [n] Evi writes after a claim into links the Markdown shows as
 * chips; code (fenced or inline) is left alone.
 */
export function linkCitations(text: string, sources: ChatSource[] | undefined) {
  if (!sources?.length) return text
  const known = new Set(sources.map((source) => source.n))
  return text
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part.replace(/\[(\d{1,2})\](?!\()/g, (match, n: string) =>
            known.has(Number(n)) ? `[${n}](#evi-source-${n})` : match
          )
    )
    .join("")
}

const dateFormat = (locale: string) => new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" })

/** A number in the text that opens the mail it points at. */
export function CitationChip({ n }: { n: number }) {
  const { sources, open } = useContext(SourcesContext)
  const { locale } = useI18n()
  const source = sources.find((item) => item.n === n)
  if (!source) return <span>[{n}]</span>
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="evi-cite"
          onClick={() => open(source)}
          aria-label={source.subject}
        >
          {n}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" className="evi-cite-tip">
        <strong>{source.subject}</strong>
        <span>
          {source.from} · {dateFormat(locale).format(new Date(source.date))}
        </span>
      </TooltipContent>
    </Tooltip>
  )
}

/** The mails the answer points at, each one opening in Even mailen. */
export function SourceList({ sources }: { sources: ChatSource[] }) {
  const { open } = useContext(SourcesContext)
  const { t, locale } = useI18n()
  if (!sources.length) return null
  const format = dateFormat(locale)
  return (
    <div className="evi-sources">
      <p className="evi-sources-head">{t.message.sources}</p>
      <ul>
        {sources.map((source) => (
          <li key={source.n}>
            <button
              type="button"
              className="evi-source"
              onClick={() => open(source)}
            >
              <span className="evi-source-n">{source.n}</span>
              <HugeiconsIcon icon={Mail01Icon} strokeWidth={1.75} aria-hidden="true" className="evi-source-icon" />
              <span className="evi-source-subject">{source.subject}</span>
              <span className="evi-source-meta">
                {source.from}
                {source.from ? " · " : ""}
                {format.format(new Date(source.date))}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
