import { useEffect, useRef, useState } from "react"
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist"
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url"
import { Spinner } from "@even/ui/components/spinner"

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

  return (
    <div ref={scroller} className="h-full w-full overflow-auto">
      {!doc ? (
        <div className="flex h-full items-center justify-center">
          <Spinner className="size-5" />
        </div>
      ) : (
        <div className="flex w-max min-w-full flex-col items-center gap-4 px-6 py-6">
          {sizes.map((size, index) => (
            <PdfPage key={index} doc={doc} number={index + 1} width={size.width * fit * zoom} height={size.height * fit * zoom} />
          ))}
        </div>
      )}
    </div>
  )
}

/** Drawn once it comes near the screen, and again (sharper) after zooming. */
function PdfPage({ doc, number, width, height }: { doc: PDFDocumentProxy; number: number; width: number; height: number }) {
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
      className="shrink-0 rounded-sm bg-white shadow-[0_1px_3px_rgb(0_0_0/0.12),0_8px_24px_-8px_rgb(0_0_0/0.25)] ring-1 ring-black/5"
      style={{ width, height }}
    />
  )
}
