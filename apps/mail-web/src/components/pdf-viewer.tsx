import { useEffect, useRef, useState } from "react"
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist"
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url"
import { Spinner } from "@even/ui/components/spinner"
import { cn } from "@even/ui/lib/utils"

GlobalWorkerOptions.workerSrc = workerUrl

/** Pages past this are left out, so a huge file cannot stall the reader. */
const MAX_PAGES = 100
/** The widest a page is drawn at 100%: a comfortable reading width, as in Preview. */
const MAX_FIT_WIDTH = 880
const GUTTER = 48

type Size = { width: number; height: number }

/**
 * PDFs drawn by pdf.js instead of the webview's own viewer, whose floating
 * toolbar cannot be styled or hidden. `zoom` is relative to the fitted width.
 */
export default function PdfViewer({
  data,
  zoom,
  onLoaded,
  onFailed,
}: {
  data: Blob
  zoom: number
  onLoaded: (pages: number) => void
  onFailed: () => void
}) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null)
  const [sizes, setSizes] = useState<Size[]>([])
  const scroller = useRef<HTMLDivElement>(null)
  const [available, setAvailable] = useState(0)

  useEffect(() => {
    let live = true
    let loading: ReturnType<typeof getDocument> | null = null
    void (async () => {
      try {
        loading = getDocument({ data: new Uint8Array(await data.arrayBuffer()) })
        const pdf = await loading.promise
        const count = Math.min(pdf.numPages, MAX_PAGES)
        const pages = await Promise.all(
          Array.from({ length: count }, (_, index) =>
            pdf.getPage(index + 1).then((page) => {
              const { width, height } = page.getViewport({ scale: 1 })
              return { width, height }
            })
          )
        )
        if (!live) return
        setSizes(pages)
        setDoc(pdf)
        onLoaded(pdf.numPages)
      } catch {
        if (live) onFailed()
      }
    })()
    return () => {
      live = false
      void loading?.destroy()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per file
  }, [data])

  useEffect(() => {
    const element = scroller.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => setAvailable(entry?.contentRect.width ?? 0))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const widest = Math.max(1, ...sizes.map((size) => size.width))
  const fit = Math.min(MAX_FIT_WIDTH, Math.max(200, available - GUTTER)) / widest

  const pageElements = useRef<(HTMLDivElement | null)[]>([])
  const [current, setCurrent] = useState(1)

  // The page that fills most of the upper third is the one being read.
  useEffect(() => {
    const element = scroller.current
    if (!element || !doc) return
    const onScroll = () => {
      const line = element.scrollTop + element.clientHeight / 3
      let page = 1
      pageElements.current.forEach((node, index) => {
        if (node && node.offsetTop <= line) page = index + 1
      })
      setCurrent(page)
    }
    onScroll()
    element.addEventListener("scroll", onScroll, { passive: true })
    return () => element.removeEventListener("scroll", onScroll)
  }, [doc, sizes.length])

  const goTo = (page: number) => {
    const element = scroller.current
    const node = pageElements.current[page - 1]
    if (element && node) element.scrollTo({ top: node.offsetTop - 24, behavior: "smooth" })
  }

  const multiple = sizes.length > 1

  return (
    <div className="flex h-full w-full">
      {doc && multiple && <Thumbnails doc={doc} sizes={sizes} current={current} onSelect={goTo} />}
      <div ref={scroller} className="relative h-full min-w-0 flex-1 overflow-auto">
        {!doc ? (
          <div className="flex h-full items-center justify-center">
            <Spinner className="size-5" />
          </div>
        ) : (
          <div className="flex w-max min-w-full flex-col items-center gap-4 px-6 py-6">
            {sizes.map((size, index) => (
              <div key={index} ref={(node) => void (pageElements.current[index] = node)}>
                <PdfPage doc={doc} number={index + 1} width={size.width * fit * zoom} height={size.height * fit * zoom} />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

const THUMB_WIDTH = 104

/** The pages in small, beside the document, as in Preview. */
function Thumbnails({
  doc,
  sizes,
  current,
  onSelect,
}: {
  doc: PDFDocumentProxy
  sizes: Size[]
  current: number
  onSelect: (page: number) => void
}) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  useEffect(() => {
    buttons.current[current - 1]?.scrollIntoView({ block: "nearest" })
  }, [current])
  return (
    <nav className="hidden w-36 shrink-0 flex-col items-center gap-3 overflow-y-auto border-r bg-background/40 py-4 sm:flex">
      {sizes.map((size, index) => {
        const number = index + 1
        const active = number === current
        return (
          <button
            key={index}
            ref={(node) => void (buttons.current[index] = node)}
            type="button"
            aria-label={`${number}`}
            aria-current={active ? "page" : undefined}
            className="group/thumb flex flex-col items-center gap-1.5 rounded-lg p-1.5 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            onClick={() => onSelect(number)}
          >
            <span
              className={cn(
                "block rounded-[3px] ring-offset-2 ring-offset-background transition-shadow",
                active ? "ring-2 ring-primary" : "ring-1 ring-foreground/10 group-hover/thumb:ring-foreground/25"
              )}
            >
              <PdfPage doc={doc} number={number} width={THUMB_WIDTH} height={(size.height / size.width) * THUMB_WIDTH} flat />
            </span>
            <span className={cn("text-[11px] tabular-nums", active ? "font-medium text-foreground" : "text-muted-foreground")}>
              {number}
            </span>
          </button>
        )
      })}
    </nav>
  )
}

/** Drawn once it comes near the screen, and again (sharper) after zooming. */
function PdfPage({
  doc,
  number,
  width,
  height,
  flat = false,
}: {
  doc: PDFDocumentProxy
  number: number
  width: number
  height: number
  /** A thumbnail: no shadow, and no rounding beyond its frame. */
  flat?: boolean
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [near, setNear] = useState(number <= 2)

  useEffect(() => {
    if (near || !canvas.current) return
    const observer = new IntersectionObserver(([entry]) => entry?.isIntersecting && setNear(true), { rootMargin: "800px 0px" })
    observer.observe(canvas.current)
    return () => observer.disconnect()
  }, [near])

  useEffect(() => {
    const element = canvas.current
    if (!near || !element || width <= 0) return
    let render: { cancel: () => void; promise: Promise<void> } | null = null
    let live = true
    // Wait for zooming to settle before drawing at the new size.
    const timer = window.setTimeout(async () => {
      const page = await doc.getPage(number)
      if (!live) return
      const base = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: (width / base.width) * window.devicePixelRatio })
      const drawing = document.createElement("canvas")
      drawing.width = Math.floor(viewport.width)
      drawing.height = Math.floor(viewport.height)
      render = page.render({ canvas: drawing, viewport })
      try {
        await render.promise
      } catch {
        return
      }
      if (!live) return
      // Swapped in whole, so a page never flashes blank while it redraws.
      element.width = drawing.width
      element.height = drawing.height
      element.getContext("2d")?.drawImage(drawing, 0, 0)
    }, 120)
    return () => {
      live = false
      window.clearTimeout(timer)
      render?.cancel()
    }
  }, [doc, number, width, near])

  return (
    <canvas
      ref={canvas}
      aria-label={`${number}`}
      className={cn(
        "block shrink-0 bg-white",
        flat ? "rounded-[3px]" : "rounded-sm shadow-[0_1px_3px_rgb(0_0_0/0.12),0_8px_24px_-8px_rgb(0_0_0/0.25)] ring-1 ring-black/5"
      )}
      style={{ width, height }}
    />
  )
}
