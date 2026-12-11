import { useEffect, useMemo, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import type { MailThreadMessage } from "@even/mail-core/types"
import { Button } from "@even/ui/components/button"
import { buildEmailDocument, hasOwnBackground, hasRemoteImages, sanitizeEmail, withoutQuote } from "@even/ui/lib/email-html"
import { useTheme } from "@even/ui/lib/theme"
import { cn } from "@even/ui/lib/utils"
import { useI18n } from "@/i18n"
import { API_URL, requestHeaders } from "@/lib/api"

/** Even mailen's choice (same storage): remote images load only when asked, as they tell the sender you looked. */
const REMOTE_IMAGES_KEY = "even.mail.remote-images"
const alwaysShowImages = () => {
  try {
    return localStorage.getItem(REMOTE_IMAGES_KEY) === "always"
  } catch {
    return false
  }
}

/** Types a browser only ever draws. SVG can carry scripts, so it stays out. */
const SAFE_INLINE = /^image\/(png|jpe?g|gif|webp)$/i
const MAX_INLINE_BYTES = 2 * 1024 * 1024
const MAX_INLINE_IMAGES = 20

async function inlineImage(conversationId: string, messageId: string, image: MailThreadMessage["inline"][number]) {
  const response = await fetch(`${API_URL}/api/mail/threads/${encodeURIComponent(conversationId)}/attachment`, {
    method: "POST",
    headers: requestHeaders({ "Content-Type": "application/json" }),
    credentials: "include",
    body: JSON.stringify({ messageId, attachmentId: image.id }),
  })
  if (!response.ok) throw new Error(String(response.status))
  const blob = new Blob([await response.blob()], { type: image.contentType })
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
  return { contentId: image.contentId, url }
}

/**
 * Scripts cannot run here: the sandbox omits allow-scripts. allow-same-origin is
 * only what lets this page measure the content, and is safe without scripts.
 */
function MailFrame({ html, allowImages, title }: { html: string; allowImages: boolean; title: string }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const observer = useRef<ResizeObserver | null>(null)
  const [height, setHeight] = useState(160)
  // In the dark theme plain mail goes dark too; designed mail keeps its white paper.
  const plain = !hasOwnBackground(html)
  const dark = useTheme().resolvedTheme === "dark" && plain
  const source = useMemo(() => buildEmailDocument(html, allowImages, dark, plain), [html, allowImages, dark, plain])
  useEffect(() => () => observer.current?.disconnect(), [])

  function onLoad() {
    const inner = frame.current?.contentDocument
    if (!inner?.body) return
    const content = inner.getElementById("even-mail") ?? inner.body
    const update = () => {
      const padding = inner.body.offsetHeight - inner.body.clientHeight + 24
      setHeight(Math.ceil(content.getBoundingClientRect().height + padding))
    }
    update()
    observer.current?.disconnect()
    observer.current = new ResizeObserver(update)
    observer.current.observe(content)
  }

  return (
    <iframe
      ref={frame}
      title={title}
      srcDoc={source}
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      scrolling="no"
      onLoad={onLoad}
      style={{ height }}
      className={cn("evi-mail-frame", plain ? "is-plain" : "is-paper")}
    />
  )
}

/** The mail as Even mailen shows it, without the earlier mail it quotes. */
export function MailBody({ conversationId, message }: { conversationId: string; message: MailThreadMessage }) {
  const { t } = useI18n()
  const [showImages, setShowImages] = useState(alwaysShowImages)
  const clean = useMemo(() => {
    if (!message.html) return null
    const sanitized = sanitizeEmail(message.html)
    return withoutQuote(sanitized) ?? sanitized
  }, [message.html])
  const wanted = useMemo(
    () =>
      clean
        ? message.inline
            .filter(
              (image) =>
                SAFE_INLINE.test(image.contentType) && image.size <= MAX_INLINE_BYTES && clean.includes(`cid:${image.contentId}`)
            )
            .slice(0, MAX_INLINE_IMAGES)
        : [],
    [clean, message.inline]
  )
  const images = useQuery({
    queryKey: ["evi", "mail-inline", conversationId, message.id],
    enabled: wanted.length > 0,
    staleTime: Infinity,
    gcTime: 5 * 60_000,
    queryFn: () => Promise.all(wanted.map((image) => inlineImage(conversationId, message.id, image))),
  })
  const html = useMemo(
    () => (images.data ?? []).reduce((body, image) => body?.replaceAll(`cid:${image.contentId}`, () => image.url) ?? null, clean),
    [images.data, clean]
  )

  if (!html) return <p className="evi-mail-text">{message.text?.trim()}</p>
  return (
    <>
      {!showImages && hasRemoteImages(html) && (
        <div className="evi-mail-images">
          <span>{t.message.imagesHidden}</span>
          <Button variant="outline" size="xs" onClick={() => setShowImages(true)}>
            {t.message.showImages}
          </Button>
        </div>
      )}
      <MailFrame html={html} allowImages={showImages} title={message.subject} />
    </>
  )
}
