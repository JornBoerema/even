import { lazy, Suspense, useEffect, useMemo, useState } from "react"
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import {
  Cancel01Icon,
  Doc01Icon,
  Download04Icon,
  File01Icon,
  FileMusicIcon,
  FileVideoIcon,
  FileZipIcon,
  Image01Icon,
  MinusSignIcon,
  Pdf01Icon,
  PlusSignIcon,
  Ppt01Icon,
  Txt01Icon,
  Xls01Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react"
import { Dialog, DialogContent, DialogTitle } from "@even/ui/components/dialog"
import { Button } from "@even/ui/components/button"
import { Spinner } from "@even/ui/components/spinner"
import { cn } from "@even/ui/lib/utils"
import type { MailAttachmentInfo } from "@even/mail-core/types"
import { useI18n } from "@/i18n"
import { apiBlob } from "@/lib/api"
import { saveFile } from "@/lib/downloads"
import { conversationUrl } from "@/lib/mail"
import { IconTip } from "@/components/icon-tip"

export const fetchAttachment = (threadId: string, messageId: string, attachmentId: string) =>
  apiBlob(conversationUrl(threadId, "/attachment"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messageId, attachmentId }),
  })

export function formatSize(bytes: number) {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.ceil(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

type Kind = "pdf" | "image" | "text" | "sheet" | "doc" | "slides" | "archive" | "audio" | "video" | "file"

const EXTENSION_KINDS: Record<string, Kind> = {
  pdf: "pdf",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  heic: "image",
  svg: "image",
  txt: "text",
  log: "text",
  md: "text",
  json: "text",
  csv: "sheet",
  xls: "sheet",
  xlsx: "sheet",
  numbers: "sheet",
  doc: "doc",
  docx: "doc",
  odt: "doc",
  rtf: "doc",
  pages: "doc",
  ppt: "slides",
  pptx: "slides",
  key: "slides",
  zip: "archive",
  rar: "archive",
  "7z": "archive",
  gz: "archive",
  tar: "archive",
  mp3: "audio",
  wav: "audio",
  m4a: "audio",
  mp4: "video",
  mov: "video",
  webm: "video",
}

function extension(name: string) {
  const dot = name.lastIndexOf(".")
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ""
}

function kindOf(attachment: MailAttachmentInfo): Kind {
  const type = attachment.contentType.toLowerCase()
  if (type === "application/pdf") return "pdf"
  if (type.startsWith("image/")) return "image"
  if (type.startsWith("audio/")) return "audio"
  if (type.startsWith("video/")) return "video"
  return EXTENSION_KINDS[extension(attachment.name)] ?? (type.startsWith("text/") ? "text" : "file")
}

const KIND_STYLE: Record<Kind, { icon: IconSvgElement; tone: string }> = {
  pdf: { icon: Pdf01Icon, tone: "bg-red-500/10 text-red-600 dark:text-red-400" },
  image: { icon: Image01Icon, tone: "bg-violet-500/10 text-violet-600 dark:text-violet-400" },
  text: { icon: Txt01Icon, tone: "bg-muted text-muted-foreground" },
  sheet: { icon: Xls01Icon, tone: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" },
  doc: { icon: Doc01Icon, tone: "bg-blue-500/10 text-blue-600 dark:text-blue-400" },
  slides: { icon: Ppt01Icon, tone: "bg-orange-500/10 text-orange-600 dark:text-orange-400" },
  archive: { icon: FileZipIcon, tone: "bg-amber-500/10 text-amber-600 dark:text-amber-400" },
  audio: { icon: FileMusicIcon, tone: "bg-pink-500/10 text-pink-600 dark:text-pink-400" },
  video: { icon: FileVideoIcon, tone: "bg-sky-500/10 text-sky-600 dark:text-sky-400" },
  file: { icon: File01Icon, tone: "bg-muted text-muted-foreground" },
}

/** A short label for the type, such as "PDF" or "DOCX". */
function typeLabel(attachment: MailAttachmentInfo) {
  const ext = extension(attachment.name)
  if (ext && ext.length <= 5) return ext.toUpperCase()
  return kindOf(attachment) === "pdf" ? "PDF" : ""
}

/**
 * What the reader can draw, and as which type: the file's own type is not trusted,
 * so an HTML or SVG file never reaches a frame. Text is shown as text.
 */
type Preview = { as: "pdf" | "image" | "text"; type: string }

const PREVIEW_IMAGES = /^image\/(png|jpe?g|gif|webp)$/i
const IMAGE_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" }
const TEXT_EXTENSIONS = new Set(["txt", "log", "md", "csv", "json"])
/** Larger text is cut, so the reader stays quick. */
const MAX_TEXT_BYTES = 512 * 1024

function previewOf(attachment: MailAttachmentInfo): Preview | null {
  const type = attachment.contentType.toLowerCase()
  const ext = extension(attachment.name)
  if (type === "application/pdf" || ext === "pdf") return { as: "pdf", type: "application/pdf" }
  if (PREVIEW_IMAGES.test(type)) return { as: "image", type }
  if (IMAGE_TYPES[ext]) return { as: "image", type: IMAGE_TYPES[ext] }
  if (type === "text/plain" || type === "text/csv" || TEXT_EXTENSIONS.has(ext)) return { as: "text", type: "text/plain" }
  return null
}

type AttachmentRef = { threadId: string; messageId: string; attachment: MailAttachmentInfo }

const attachmentQuery = ({ threadId, messageId, attachment }: AttachmentRef) => ({
  queryKey: ["mail-attachment", threadId, messageId, attachment.id],
  queryFn: () => fetchAttachment(threadId, messageId, attachment.id),
  // Previewed, then downloaded: the second asks nothing of the server.
  staleTime: Infinity,
  gcTime: 5 * 60 * 1000,
})

type Strings = ReturnType<typeof useI18n>["t"]["conversation"]

async function download(client: QueryClient, ref: AttachmentRef, t: Strings) {
  const name = ref.attachment.name
  const id = toast.loading(t.downloading(name))
  try {
    const blob = await client.fetchQuery(attachmentQuery(ref))
    const saved = await saveFile(name, blob)
    toast.success(t.downloaded(name), {
      id,
      action: saved.open ? { label: t.openFile, onClick: saved.open } : undefined,
    })
  } catch {
    toast.error(t.downloadFailed, { id })
  }
}

function FileTile({ attachment, className }: { attachment: MailAttachmentInfo; className?: string }) {
  const style = KIND_STYLE[kindOf(attachment)]
  return (
    <span className={cn("flex size-9 shrink-0 items-center justify-center rounded-lg", style.tone, className)}>
      <HugeiconsIcon icon={style.icon} strokeWidth={1.75} aria-hidden="true" className="size-[18px]" />
    </span>
  )
}

function Meta({ attachment }: { attachment: MailAttachmentInfo }) {
  const label = typeLabel(attachment)
  return (
    <span className="truncate text-xs text-muted-foreground tabular-nums">
      {label ? `${label} · ` : ""}
      {formatSize(attachment.size)}
    </span>
  )
}

function AttachmentCard({ attachment, onPreview, onDownload }: { attachment: MailAttachmentInfo; onPreview: () => void; onDownload: () => void }) {
  const t = useI18n().t.conversation
  const available = Boolean(attachment.id)
  return (
    <div
      className={cn(
        "group/file relative flex h-14 w-64 max-w-full items-center gap-2.5 rounded-xl border bg-card pr-2 pl-2.5 transition-colors",
        available && "hover:border-foreground/15 hover:bg-accent/50"
      )}
    >
      {available ? (
        <button
          type="button"
          className="absolute inset-0 rounded-xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          aria-label={t.preview(attachment.name)}
          onClick={onPreview}
        />
      ) : null}
      <FileTile attachment={attachment} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[13px] leading-5 font-medium" title={attachment.name}>
          {attachment.name}
        </span>
        <Meta attachment={attachment} />
      </span>
      {available && (
        <IconTip label={t.download(attachment.name)}>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="relative shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/file:opacity-100 group-focus-within/file:opacity-100 hover:text-foreground focus-visible:opacity-100 pointer-coarse:opacity-100"
            aria-label={t.download(attachment.name)}
            onClick={onDownload}
          >
            <HugeiconsIcon icon={Download04Icon} strokeWidth={1.75} aria-hidden="true" className="size-4" />
          </Button>
        </IconTip>
      )}
    </div>
  )
}

/** A blob URL for the reader, of the type it is drawn as, revoked when it closes. */
function useObjectUrl(blob: Blob | undefined, type: string | undefined) {
  const url = useMemo(() => (blob && type ? URL.createObjectURL(new Blob([blob], { type })) : null), [blob, type])
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url])
  return url
}

function TextPreview({ blob }: { blob: Blob }) {
  const [text, setText] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void blob
      .slice(0, MAX_TEXT_BYTES)
      .text()
      .then((value) => live && setText(value))
    return () => {
      live = false
    }
  }, [blob])
  if (text === null) return <Spinner className="m-auto size-5" />
  return (
    <pre className="h-full w-full overflow-auto bg-background p-5 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap">
      {text}
    </pre>
  )
}

const PdfViewer = lazy(() => import("@/components/pdf-viewer"))

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3]

function PreviewBody({
  reference,
  preview,
  zoom,
  onPages,
}: {
  reference: AttachmentRef
  preview: Preview | null
  zoom: number
  onPages: (pages: number | null) => void
}) {
  const t = useI18n().t.conversation
  const file = useQuery({ ...attachmentQuery(reference), enabled: preview !== null })
  const url = useObjectUrl(preview?.as === "image" ? file.data : undefined, preview?.type)
  const [pdfFailed, setPdfFailed] = useState(false)

  if (!preview) {
    return (
      <div className="m-auto flex max-w-xs flex-col items-center gap-3 p-6 text-center">
        <FileTile attachment={reference.attachment} className="size-12 rounded-xl" />
        <p className="text-sm text-muted-foreground">{t.noPreview}</p>
      </div>
    )
  }
  if (file.isError || pdfFailed) return <p className="m-auto p-6 text-sm text-muted-foreground">{t.previewFailed}</p>
  if (!file.data) return <Spinner className="m-auto size-5" />
  if (preview.as === "text") return <TextPreview blob={file.data} />
  if (preview.as === "pdf") {
    return (
      <Suspense fallback={<Spinner className="m-auto size-5" />}>
        <PdfViewer data={file.data} zoom={zoom} onLoaded={onPages} onFailed={() => setPdfFailed(true)} />
      </Suspense>
    )
  }
  if (!url) return null
  return (
    <div className="flex h-full w-full items-center justify-center overflow-auto p-6">
      <img src={url} alt={reference.attachment.name} className="max-h-full max-w-full rounded-md object-contain shadow-sm" />
    </div>
  )
}

/** Quiet icons with a tip, as in the toolbar above a conversation. */
function HeaderAction({
  icon,
  label,
  shortcut,
  disabled,
  onClick,
}: {
  icon: IconSvgElement
  label: string
  shortcut?: string
  disabled?: boolean
  onClick?: () => void
}) {
  return (
    <IconTip label={label} shortcut={shortcut} side="bottom">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="text-muted-foreground hover:text-foreground"
        aria-label={label}
        disabled={disabled}
        onClick={onClick}
      >
        <HugeiconsIcon icon={icon} strokeWidth={1.75} aria-hidden="true" />
      </Button>
    </IconTip>
  )
}

function ZoomControls({ zoom, onZoom }: { zoom: number; onZoom: (zoom: number) => void }) {
  const t = useI18n().t.conversation
  const index = ZOOMS.indexOf(zoom)
  return (
    <div className="flex items-center">
      <HeaderAction icon={MinusSignIcon} label={t.zoomOut} shortcut="⌘−" disabled={index <= 0} onClick={() => onZoom(ZOOMS[index - 1] ?? zoom)} />
      <IconTip label={t.resetZoom} shortcut="⌘0" side="bottom">
        <button
          type="button"
          className="h-7 w-12 rounded-md text-center text-xs text-muted-foreground tabular-nums transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
          aria-label={t.resetZoom}
          onClick={() => onZoom(1)}
        >
          {Math.round(zoom * 100)}%
        </button>
      </IconTip>
      <HeaderAction icon={PlusSignIcon} label={t.zoomIn} shortcut="⌘+" disabled={index >= ZOOMS.length - 1} onClick={() => onZoom(ZOOMS[index + 1] ?? zoom)} />
    </div>
  )
}

function AttachmentPreview({
  reference,
  onClose,
  onDownload,
}: {
  reference: AttachmentRef | null
  onClose: () => void
  onDownload: (ref: AttachmentRef) => void
}) {
  const t = useI18n().t.conversation
  // Kept through the closing animation.
  const [shown, setShown] = useState(reference)
  const [zoom, setZoom] = useState(1)
  const [pages, setPages] = useState<number | null>(null)
  if (reference && reference !== shown) {
    setShown(reference)
    setZoom(1)
    setPages(null)
  }
  const current = reference ?? shown
  const attachment = current?.attachment
  const preview = useMemo(() => (attachment ? previewOf(attachment) : null), [attachment])
  const zoomable = preview?.as === "pdf"

  // ⌘+ / ⌘− / ⌘0, as in Preview.
  useEffect(() => {
    if (!reference || !zoomable) return
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return
      const index = ZOOMS.indexOf(zoom)
      const next =
        event.key === "=" || event.key === "+" ? ZOOMS[index + 1] : event.key === "-" ? ZOOMS[index - 1] : event.key === "0" ? 1 : undefined
      if (next === undefined) return
      event.preventDefault()
      setZoom(next)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [reference, zoomable, zoom])

  return (
    <Dialog open={reference !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="flex h-[min(88vh,60rem)] w-[min(calc(100%-2rem),64rem)] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none"
      >
        {current && attachment && (
          <>
            <header className="flex h-14 shrink-0 items-center gap-2.5 border-b px-3">
              <FileTile attachment={attachment} className="size-8" />
              <div className="flex min-w-0 flex-1 flex-col">
                <DialogTitle className="truncate text-[13px] leading-5 font-medium">{attachment.name}</DialogTitle>
                <span className="truncate text-xs text-muted-foreground tabular-nums">
                  {[typeLabel(attachment), formatSize(attachment.size), pages ? t.pages(pages) : null].filter(Boolean).join(" · ")}
                </span>
              </div>
              <div className="flex items-center gap-0.5">
                {zoomable && (
                  <>
                    <ZoomControls zoom={zoom} onZoom={setZoom} />
                    <span aria-hidden="true" className="mx-1.5 h-4 w-px bg-border" />
                  </>
                )}
                <HeaderAction icon={Download04Icon} label={t.downloadShort} onClick={() => onDownload(current)} />
                <HeaderAction icon={Cancel01Icon} label={t.closePreview} shortcut="Esc" onClick={onClose} />
              </div>
            </header>
            <div className="flex min-h-0 flex-1 bg-muted/50">
              <PreviewBody reference={current} preview={preview} zoom={zoom} onPages={setPages} />
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function AttachmentList({ threadId, messageId, attachments }: { threadId: string; messageId: string; attachments: MailAttachmentInfo[] }) {
  const t = useI18n().t.conversation
  const client = useQueryClient()
  const [previewing, setPreviewing] = useState<AttachmentRef | null>(null)
  const save = (ref: AttachmentRef) => void download(client, ref, t)
  return (
    <>
      <ul aria-label={t.attachments} className="flex flex-wrap gap-2">
        {attachments.map((attachment, index) => {
          const ref = { threadId, messageId, attachment }
          return (
            <li key={`${attachment.name}-${index}`} className="max-w-full">
              <AttachmentCard attachment={attachment} onPreview={() => setPreviewing(ref)} onDownload={() => save(ref)} />
            </li>
          )
        })}
      </ul>
      <AttachmentPreview reference={previewing} onClose={() => setPreviewing(null)} onDownload={save} />
    </>
  )
}
