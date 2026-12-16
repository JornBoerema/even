import { useCallback, useEffect, useRef, useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { toast } from "sonner"
import { HugeiconsIcon } from "@hugeicons/react"
import { Copy01Icon, Download04Icon } from "@hugeicons/core-free-icons"
import { Button } from "@even/ui/components/button"
import { Brand } from "./brand"
import { AnnotationCanvas, type CanvasHandle } from "./annotate/canvas"
import { AnnotationToolbar } from "./annotate/toolbar"
import { useHistory } from "./annotate/history"
import { COLORS, TOOL_KEYS, type Shape, type StrokeSize, type Tool } from "./annotate/types"
import { captureUrl, chooseSavePath, commands, isMac, timestamp } from "./lib"
import { useI18n } from "./i18n"

const mod = isMac ? "⌘" : "Ctrl+"

/**
 * Loads a capture as a same-origin blob image, so the canvas stays exportable
 * (an image straight from the capture:// protocol would taint it).
 */
function useCaptureImage(id: string) {
  const [image, setImage] = useState<HTMLImageElement | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    let url: string | undefined
    const timeout = window.setTimeout(() => {
      controller.abort()
      setFailed(true)
    }, 10000)

    async function load() {
      const response = await fetch(captureUrl(id), { signal: controller.signal, cache: "no-store" })
      if (!response.ok) throw new Error("Capture unavailable")
      const blob = await response.blob()
      if (controller.signal.aborted) return
      url = URL.createObjectURL(blob)
      const img = new Image()
      img.src = url
      await img.decode()
      if (!controller.signal.aborted) setImage(img)
    }

    void load()
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true)
      })
      .finally(() => window.clearTimeout(timeout))

    return () => {
      controller.abort()
      window.clearTimeout(timeout)
      if (url) URL.revokeObjectURL(url)
    }
  }, [id, attempt])

  useEffect(() => {
    if (image || failed) void invoke("editor_ready", { id })
  }, [id, image, failed])

  const retry = () => {
    setFailed(false)
    setAttempt((n) => n + 1)
  }
  return { image, failed, retry }
}

/**
 * Shows one capture with annotation tools. Copy (⌘C) copies and closes; Save (⌘S)
 * asks where, or goes straight into the save folder when the settings say so.
 */
export function Editor({ id, historyId }: { id: string; historyId: string | null }) {
  const { t } = useI18n()
  const { image, failed, retry } = useCaptureImage(id)
  const canvas = useRef<CanvasHandle>(null)
  const history = useHistory<Shape[]>([])
  const shapes = history.value
  const [tool, setTool] = useState<Tool>("arrow")
  const [color, setColor] = useState<string>(COLORS[0])
  const [size, setSize] = useState<StrokeSize>("m")
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const close = useCallback(() => void getCurrentWindow().close(), [])
  // Copying or saving a drawing also updates the history entry it came from.
  const historyHeader: Record<string, string> = historyId ? { "x-history": historyId } : {}

  /** Without drawings the original capture is used as-is (exact and fastest). */
  const exported = useCallback(async () => (shapes.length && canvas.current ? canvas.current.exportPng() : null), [shapes])

  const copy = useCallback(async () => {
    if (busy) return
    setBusy(true)
    try {
      const png = await exported()
      if (png) await invoke("copy_png", png, { headers: historyHeader })
      else await commands.copy(id)
      close()
    } catch {
      toast.error(t.editor.failed)
      setBusy(false)
    }
  }, [busy, close, exported, id, t])

  const saveAs = useCallback(async () => {
    if (busy) return
    setBusy(true)
    try {
      const target = await chooseSavePath(t.editor.fileName(timestamp()))
      if (!target) return
      const png = await exported()
      const headers = { ...historyHeader, "x-path": encodeURIComponent(target.path), ...(target.automatic && { "x-automatic": "1" }) }
      const path = png ? await invoke<string>("save_png", png, { headers }) : await commands.save(id, target)
      toast.success(t.editor.saved(path))
    } catch {
      toast.error(t.editor.failed)
    } finally {
      setBusy(false)
    }
  }, [busy, exported, id, t])

  const chooseTool = useCallback((next: Tool) => {
    setTool(next)
    if (next !== "select") setSelectedId(null)
  }, [])

  // Colour and size apply to new drawings and to the selected one.
  const restyle = (patch: Partial<Pick<Shape, "color" | "size">>) => {
    if (!selectedId) return
    history.commit(shapes.map((s) => (s.id === selectedId ? ({ ...s, ...patch } as Shape) : s)))
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) return
      const modifier = isMac ? event.metaKey : event.ctrlKey
      const key = event.key.toLowerCase()
      if (modifier && key === "z") {
        event.preventDefault()
        if (event.shiftKey) history.redo()
        else history.undo()
      } else if (modifier && key === "c" && !window.getSelection()?.toString()) {
        event.preventDefault()
        if (!event.repeat) void copy()
      } else if (modifier && key === ",") {
        event.preventDefault()
        void commands.openSettings()
      } else if (modifier && key === "s") {
        event.preventDefault()
        if (!event.repeat) void saveAs()
      } else if ((event.key === "Backspace" || event.key === "Delete") && selectedId) {
        history.commit(shapes.filter((s) => s.id !== selectedId))
        setSelectedId(null)
      } else if (event.key === "Escape") {
        if (selectedId) setSelectedId(null)
        else close()
      } else if (!modifier && !event.altKey && TOOL_KEYS[key]) {
        chooseTool(TOOL_KEYS[key])
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [chooseTool, close, copy, history, saveAs, selectedId, shapes])

  return (
    <div className="flex h-full flex-col bg-black">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b bg-background px-3" data-tauri-drag-region>
        <div className={isMac ? "pl-[80px]" : "pl-1"} data-tauri-drag-region>
          <Brand />
        </div>
        {image && (
          <span className="hidden text-xs text-muted-foreground tabular-nums lg:inline" data-tauri-drag-region>
            {t.editor.size(image.naturalWidth, image.naturalHeight)}
          </span>
        )}
        <div className="mx-auto" data-tauri-drag-region>
          <AnnotationToolbar
            tool={tool}
            onTool={chooseTool}
            color={color}
            onColor={(c) => {
              setColor(c)
              restyle({ color: c })
            }}
            size={size}
            onSize={(s) => {
              setSize(s)
              restyle({ size: s })
            }}
            canUndo={history.canUndo}
            canRedo={history.canRedo}
            onUndo={history.undo}
            onRedo={history.redo}
          />
        </div>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon-sm" disabled={busy} onClick={() => void saveAs()}
            aria-label={t.editor.save} title={`${t.editor.save} (${mod}S)`}>
            <HugeiconsIcon icon={Download04Icon} strokeWidth={2} />
          </Button>
          <Button variant="ghost" size="icon-sm" disabled={busy} onClick={() => void copy()}
            aria-label={t.editor.copy} title={`${t.editor.copy} (${mod}C)`}>
            <HugeiconsIcon icon={Copy01Icon} strokeWidth={2} />
          </Button>
        </div>
      </header>
      {/* The window is sized to the image, so it fills this area edge to edge. */}
      <main className="min-h-0 flex-1">
        {image ? (
          <AnnotationCanvas
            ref={canvas}
            image={image}
            tool={tool}
            color={color}
            size={size}
            shapes={shapes}
            onCommit={history.commit}
            selectedId={selectedId}
            onSelect={setSelectedId}
          />
        ) : failed ? (
          <div className="flex h-full items-center justify-center gap-3 bg-background text-sm text-foreground">
            <p role="alert">{t.editor.loadFailed}</p>
            <Button variant="outline" size="sm" onClick={retry}>{t.editor.retry}</Button>
          </div>
        ) : (
          <p className="flex h-full items-center justify-center bg-background text-sm text-muted-foreground">{t.editor.loading}</p>
        )}
      </main>
    </div>
  )
}
