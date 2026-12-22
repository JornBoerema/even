import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { ArrowDown02Icon, Copy01Icon, Refresh01Icon, Tick02Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { Button } from "@even/ui/components/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@even/ui/components/tooltip"
import { cn } from "@even/ui/lib/utils"
import { useI18n } from "@/i18n"
import { ApiError } from "@/lib/api"
import { authClient } from "@/lib/auth-client"
import {
  clearReply,
  renumberSources,
  sendMessage,
  stopReply,
  useChat,
  useReply,
  type ChatMessage,
  type Reply,
} from "@/lib/chats"
import { useSmoothText } from "@/lib/smooth"
import { Composer, type ComposerHandle } from "./composer"
import { EviFace } from "./face"
import { Markdown } from "./markdown"
import { linkCitations, SourceList, SourcesProvider } from "./sources"
import { Widget } from "./widgets"

/** Within this many pixels of the end, the view follows what Evi writes. */
const FOLLOW_MARGIN = 96

function Greeting() {
  const { t } = useI18n()
  const name = authClient.useSession().data?.user.name?.split(" ")[0] ?? ""
  const hour = new Date().getHours()
  const hello =
    hour < 6 ? t.home.night : hour < 12 ? t.home.morning : hour < 18 ? t.home.afternoon : t.home.evening
  return (
    <div className="evi-greeting">
      <EviFace className="evi-greeting-face" />
      <h1>{hello(name)}</h1>
      <p>{t.home.ask}</p>
    </div>
  )
}

function CopyButton({ text }: { text: string }) {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="evi-action"
          aria-label={t.message.copy}
          onClick={() => {
            void navigator.clipboard.writeText(text)
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
          }}
        >
          <HugeiconsIcon icon={copied ? Tick02Icon : Copy01Icon} strokeWidth={2} aria-hidden="true" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{copied ? t.message.copied : t.message.copy}</TooltipContent>
    </Tooltip>
  )
}

function Message({ chatId, message, animate }: { chatId: string; message: ChatMessage; animate: boolean }) {
  if (message.role === "user")
    return (
      <div className={cn("evi-message is-user", animate && "is-new")}>
        <div className="evi-bubble">{message.content}</div>
        <div className="evi-actions">
          <CopyButton text={message.content} />
        </div>
      </div>
    )
  return (
    <div className={cn("evi-message is-evi", animate && "is-new")}>
      <SourcesProvider sources={message.sources}>
        {message.content && <Markdown text={linkCitations(message.content, message.sources)} />}
        {message.widgets?.map((widget) => <Widget key={widget.id} chatId={chatId} widget={widget} />)}
        <SourceList sources={message.sources ?? []} />
      </SourcesProvider>
      <div className="evi-actions">
        <CopyButton text={message.content} />
      </div>
    </div>
  )
}

/** The answer while it is written, at an even pace. */
function LiveReply({ chatId, reply }: { chatId: string; reply: Reply }) {
  const { t } = useI18n()
  const writing = reply.status === "writing"
  const text = useSmoothText(reply.text, writing)
  const widgets = reply.widgets ?? []
  if (reply.status === "waiting" || (writing && !text && widgets.length === 0)) {
    const activity = reply.activity
    const label = !activity
      ? t.message.thinking
      : activity.kind === "searching"
        ? activity.query
          ? t.message.searchingFor(activity.query)
          : t.message.searching
        : activity.kind === "plugin" && activity.query
          ? t.message.lookingIn(activity.query)
          : t.message.activity[activity.kind]
    return (
      <div className="evi-message is-evi is-new">
        <div className="evi-thinking" role="status">
          <EviFace thinking className="size-5" />
          <span key={label} className="evi-thinking-label">
            {label}
          </span>
        </div>
      </div>
    )
  }
  if (!writing) return null
  // Numbered as it will be kept: 1, 2, 3 in the order they are cited.
  const live = renumberSources(text, reply.sources)
  return (
    <div className="evi-message is-evi is-live" aria-live="polite" aria-busy="true">
      <SourcesProvider sources={live.sources}>
        {live.text && <Markdown text={linkCitations(live.text, live.sources)} />}
        {widgets.map((widget) => (
          <Widget key={widget.id} chatId={chatId} widget={widget} />
        ))}
      </SourcesProvider>
    </div>
  )
}

function Ended({ reply, canRetry, onRetry }: { reply: Reply; canRetry: boolean; onRetry: () => void }) {
  const { t } = useI18n()
  if (reply.status !== "failed" && reply.status !== "stopped") return null
  return (
    <div className={cn("evi-ended is-new", reply.status === "failed" && "is-failed")} role={reply.status === "failed" ? "alert" : undefined}>
      <span>{reply.status === "failed" ? (reply.error ?? t.message.failed) : t.message.stopped}</span>
      {canRetry && (
        <Button variant="outline" size="xs" onClick={onRetry}>
          <HugeiconsIcon icon={Refresh01Icon} strokeWidth={2} aria-hidden="true" />
          {t.message.retry}
        </Button>
      )}
    </div>
  )
}

/**
 * One conversation, or a new one: then a greeting with the field in the
 * middle, which glides down to its place once the first question is asked.
 */
export function Conversation({
  id,
  isNew,
  onStarted,
  onNew,
}: {
  id: string
  isNew: boolean
  onStarted: (id: string) => void
  onNew: () => void
}) {
  const { t } = useI18n()
  const client = useQueryClient()
  const chat = useChat(isNew ? null : id)
  const reply = useReply(id)
  const messages = chat.data?.messages ?? []
  const busy = reply?.status === "waiting" || reply?.status === "writing"
  const empty = messages.length === 0 && !reply
  const loading = !isNew && chat.isPending
  const gone = chat.error instanceof ApiError && chat.error.status === 404

  const composer = useRef<ComposerHandle>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const composerBox = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const [showDown, setShowDown] = useState(false)

  // What was there on opening shows at once; what is added afterwards moves in.
  const seen = useRef<Set<string> | null>(null)
  if (seen.current === null && !loading) seen.current = new Set(messages.map((message) => message.id))

  const send = (text: string) => {
    clearReply(id)
    following.current = true
    void sendMessage(client, id, text)
    if (isNew) onStarted(id)
  }

  // The field glides from the middle to the foot (and back): it is laid out at
  // its new place, then moved from where it was.
  const lastTop = useRef<number | null>(null)
  useLayoutEffect(() => {
    const box = composerBox.current
    if (!box) return
    const top = box.getBoundingClientRect().top
    const from = lastTop.current
    lastTop.current = top
    if (from === null || Math.abs(from - top) < 2) return
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return
    box.animate([{ transform: `translateY(${from - top}px)` }, { transform: "translateY(0)" }], {
      duration: 420,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    })
  }, [empty, loading])

  // Follows the answer as it grows, unless you scrolled up to read.
  useLayoutEffect(() => {
    const element = scroller.current
    if (element && following.current) element.scrollTop = element.scrollHeight
  })
  useEffect(() => {
    const element = scroller.current
    if (!element) return
    const update = () => {
      const distance = element.scrollHeight - element.scrollTop - element.clientHeight
      following.current = distance < FOLLOW_MARGIN
      setShowDown(distance > FOLLOW_MARGIN * 2)
    }
    // The answer growing under a still view doesn't scroll: watch the size too.
    const observer = new ResizeObserver(() => {
      if (following.current) element.scrollTop = element.scrollHeight
      update()
    })
    if (element.firstElementChild) observer.observe(element.firstElementChild)
    element.addEventListener("scroll", update, { passive: true })
    return () => {
      observer.disconnect()
      element.removeEventListener("scroll", update)
    }
  }, [empty])

  useEffect(() => {
    if (!loading) composer.current?.focus()
  }, [loading])

  if (gone)
    return (
      <div className="evi-stage is-empty">
        <div className="evi-gone">
          <p>{t.chat.gone}</p>
          <Button variant="outline" size="sm" onClick={onNew}>
            {t.chat.newChat}
          </Button>
        </div>
      </div>
    )

  const last = messages.at(-1)
  return (
    <div className={cn("evi-stage", empty && !loading && "is-empty")}>
      {empty && !loading ? (
        <Greeting />
      ) : (
        <div className="evi-scroll" ref={scroller}>
          <div className="evi-thread">
            {loading ? (
              <div className="evi-loading" aria-label={t.shell.loading}>
                <span />
                <span />
                <span />
              </div>
            ) : (
              messages.map((message) => (
                <Message key={message.id} chatId={id} message={message} animate={!seen.current?.has(message.id)} />
              ))
            )}
            {reply && <LiveReply chatId={id} reply={reply} />}
            {reply && (
              <Ended
                reply={reply}
                canRetry={last?.role === "user"}
                onRetry={() => {
                  clearReply(id)
                  following.current = true
                  void sendMessage(client, id)
                }}
              />
            )}
          </div>
        </div>
      )}
      <div className="evi-dock" ref={composerBox}>
        <button
          type="button"
          className={cn("evi-down", showDown && !empty && "is-shown")}
          aria-label={t.message.toBottom}
          tabIndex={showDown ? 0 : -1}
          onClick={() => {
            const element = scroller.current
            following.current = true
            element?.scrollTo({ top: element.scrollHeight, behavior: "smooth" })
          }}
        >
          <HugeiconsIcon icon={ArrowDown02Icon} strokeWidth={2} aria-hidden="true" />
        </button>
        <Composer ref={composer} busy={busy} replying={!empty} onSend={send} onStop={() => stopReply(id)} />
        {empty && !loading ? (
          <div className="evi-suggestions">
            {Object.values(t.home.suggestions).map((suggestion, index) => (
              <button
                key={index}
                type="button"
                className="evi-suggestion"
                style={{ animationDelay: `${120 + index * 50}ms` }}
                onClick={() => composer.current?.fill(suggestion.prompt)}
              >
                {suggestion.label}
              </button>
            ))}
          </div>
        ) : (
          <p className="evi-hint">{t.composer.hint}</p>
        )}
      </div>
    </div>
  )
}
