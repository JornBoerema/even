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

const sender = (name: string | null, email: string | null) =>
  name && email && name !== email ? `${name} <${email}>` : (name ?? email ?? "")

/** A quick look at a mail Evi pointed at, from the text kept for Evi. */
function MailPreviewDialog({ source, onClose }: { source: ChatSource | null; onClose: () => void }) {
  const { t, locale } = useI18n()
  const openApp = useAppSwitcher()?.open
  // Kept while the dialog closes, so its content doesn't vanish mid-animation.
  const [shown, setShown] = useState(source)
  if (source && source !== shown) setShown(source)
  const mail = useQuery({
    queryKey: ["evi", "mail", shown?.messageId],
    queryFn: () => api<MailPreview>(`/api/evi/mail/${encodeURIComponent(shown!.messageId)}`),
    enabled: Boolean(shown),
    staleTime: 5 * 60_000,
    retry: false,
  })
  const date = shown
    ? new Intl.DateTimeFormat(locale, { dateStyle: "long", timeStyle: "short" }).format(new Date(mail.data?.date ?? shown.date))
    : ""
  return (
    <Dialog open={Boolean(source)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="evi-mail-dialog sm:max-w-2xl">
        <div className="evi-mail-head">
          <DialogTitle className="evi-mail-subject">{mail.data?.subject || shown?.subject}</DialogTitle>
          <DialogDescription asChild>
            <div className="evi-mail-meta">
              <p>
                <span>{t.message.mailFrom}</span> {mail.data ? sender(mail.data.fromName, mail.data.fromEmail) : shown?.from}
              </p>
              {mail.data?.to && (
                <p>
                  <span>{t.message.mailTo}</span> {mail.data.to}
                </p>
              )}
              <p>{date}</p>
            </div>
          </DialogDescription>
        </div>
        <div className="evi-mail-body">
          {mail.isPending ? (
            <div className="evi-mail-loading" aria-label={t.shell.loading}>
              <span />
              <span />
              <span />
              <span />
            </div>
          ) : mail.data ? (
            <p>{mail.data.body.trim()}</p>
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
