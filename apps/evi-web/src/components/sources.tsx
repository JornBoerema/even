import { createContext, useContext, useMemo, type ReactNode } from "react"
import { Mail01Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useAppSwitcher } from "@even/ui/components/app-switcher"
import { Tooltip, TooltipContent, TooltipTrigger } from "@even/ui/components/tooltip"
import { cn } from "@even/ui/lib/utils"
import { useI18n } from "@/i18n"
import type { ChatSource } from "@/lib/chats"

type SourcesState = { sources: ChatSource[]; open: ((source: ChatSource) => void) | null }

const SourcesContext = createContext<SourcesState>({ sources: [], open: null })

/** Where a mail opens in Even mailen. */
const mailPlace = (source: ChatSource) =>
  `/?${new URLSearchParams({ open: source.messageId, account: source.accountId, subject: source.subject })}`

/** The mails an answer may point at, for the [n] in its text and the list under it. */
export function SourcesProvider({ sources, children }: { sources: ChatSource[] | undefined; children: ReactNode }) {
  const switcher = useAppSwitcher()
  const openApp = switcher?.open
  const value = useMemo<SourcesState>(
    () => ({ sources: sources ?? [], open: openApp ? (source) => openApp("mail", mailPlace(source)) : null }),
    [sources, openApp]
  )
  return <SourcesContext.Provider value={value}>{children}</SourcesContext.Provider>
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
          className={cn("evi-cite", !open && "is-static")}
          onClick={open ? () => open(source) : undefined}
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
              disabled={!open}
              onClick={open ? () => open(source) : undefined}
              title={open ? t.message.openMail : undefined}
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
