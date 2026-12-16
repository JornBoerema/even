import { useEffect, useRef, useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { captureUrl } from "./lib"
import { selectionRect, targetAt, visibleRect, type Point, type Rect } from "./selection"

type WindowTarget = Rect & { id: number; title: string; app: string }

const MIN_SIZE = 3
const LABEL_GAP = 16

const cancel = (id: string, failed = false) => void invoke("close_overlays", { id, failed })

function point(event: React.PointerEvent): Point {
  return {
    x: Math.max(0, Math.min(window.innerWidth, event.clientX)),
    y: Math.max(0, Math.min(window.innerHeight, event.clientY)),
  }
}

/** Select on a frozen monitor. Esc or right-click cancels the entire group. */
export function Overlay({ id, mode }: { id: string; mode: "area" | "window" }) {
  const [cursor, setCursor] = useState<Point | null>(null)
  const [start, setStart] = useState<Point | null>(null)
  const [scale, setScale] = useState(0)
  const [targets, setTargets] = useState<WindowTarget[] | null>(null)
  const submitted = useRef(false)

  useEffect(() => {
    if (mode !== "window") return
    void invoke<WindowTarget[]>("overlay_targets", { id }).then(setTargets).catch(() => cancel(id, true))
  }, [id, mode])

  useEffect(() => {
    if (scale && (mode === "area" || targets)) {
      void invoke("overlay_ready", { id }).catch(() => cancel(id, true))
    }
  }, [id, mode, scale, targets])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel(id)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [id])

  const hovered = targets && cursor ? targetAt(targets, cursor) : undefined
  const selection = start && cursor ? selectionRect(start, cursor) : null

  function finish(rect: Rect, windowId: number | null) {
    if (submitted.current) return
    submitted.current = true
    void invoke("finish_selection", {
      id,
      windowId,
      selection: { ...rect, viewportWidth: window.innerWidth, viewportHeight: window.innerHeight },
    }).catch(() => cancel(id, true))
  }

  const label = hovered
    ? `${hovered.app}${hovered.title ? ` — ${hovered.title}` : ""} · ${Math.round(hovered.width * scale)} × ${Math.round(hovered.height * scale)}`
    : selection
    ? `${Math.round(selection.width * scale)} × ${Math.round(selection.height * scale)}`
    : cursor
      ? `${Math.round(cursor.x * scale)}, ${Math.round(cursor.y * scale)}`
      : ""
  // Keep the label on screen near the right and bottom edges.
  const flipX = cursor ? cursor.x + (hovered ? 452 : 140) > window.innerWidth && cursor.x > window.innerWidth / 2 : false
  const flipY = cursor ? cursor.y + 48 > window.innerHeight : false

  return (
    <div
      className={`fixed inset-0 select-none overflow-hidden ${mode === "window" ? "cursor-pointer" : "cursor-crosshair"}`}
      onPointerMove={(event) => setCursor(point(event))}
      onPointerDown={(event) => {
        if (event.button === 2) return cancel(id)
        if (event.button !== 0 || !event.isPrimary) return
        const here = point(event)
        setCursor(here)
        if (mode === "window") {
          // A click can be the first event, with no preceding mouse move.
          const target = targetAt(targets ?? [], here)
          if (target) finish(visibleRect(target, window.innerWidth, window.innerHeight), target.id)
        } else {
          event.currentTarget.setPointerCapture(event.pointerId)
          setStart(here)
        }
      }}
      onPointerUp={(event) => {
        if (event.button !== 0 || !event.isPrimary || !start) return
        // React may batch or skip the final move on a fast drag.
        const end = point(event)
        const rect = selectionRect(start, end)
        setStart(null)
        setCursor(end)
        if (rect.width >= MIN_SIZE && rect.height >= MIN_SIZE) finish(rect, null)
      }}
      onPointerCancel={() => setStart(null)}
      onContextMenu={(event) => event.preventDefault()}
    >
      <img
        src={captureUrl(id)}
        alt=""
        draggable={false}
        className="absolute inset-0 size-full"
        onError={() => cancel(id, true)}
        onLoad={(event) => setScale(event.currentTarget.naturalWidth / window.innerWidth)}
      />

      {hovered ? (
        <div
          className="pointer-events-none absolute rounded-[10px] bg-[#f07a2b]/15 outline outline-2 outline-[#f07a2b]"
          style={{
            left: hovered.x,
            top: hovered.y,
            width: hovered.width,
            height: hovered.height,
            boxShadow: "0 0 0 100vmax rgb(0 0 0 / 0.35)",
          }}
        />
      ) : selection ? (
        <div
          className="absolute outline outline-1 outline-white/90"
          style={{
            left: selection.x,
            top: selection.y,
            width: selection.width,
            height: selection.height,
            boxShadow: "0 0 0 100vmax rgb(0 0 0 / 0.45)",
          }}
        />
      ) : (
        <div className="absolute inset-0 bg-black/30" />
      )}

      {mode === "area" && cursor && !selection && (
        <>
          <div className="pointer-events-none absolute inset-x-0 h-px bg-white/50" style={{ top: cursor.y }} />
          <div className="pointer-events-none absolute inset-y-0 w-px bg-white/50" style={{ left: cursor.x }} />
        </>
      )}

      {cursor && (mode === "area" || hovered) && (
        <span
          className={`pointer-events-none absolute truncate rounded-md bg-black/75 px-2 py-0.5 text-white ${hovered ? "max-w-[min(420px,45vw)] text-xs" : "font-mono text-[11px] tabular-nums"}`}
          style={{
            left: flipX ? undefined : cursor.x + LABEL_GAP,
            right: flipX ? window.innerWidth - cursor.x + LABEL_GAP : undefined,
            top: flipY ? cursor.y - LABEL_GAP - 20 : cursor.y + LABEL_GAP,
          }}
        >
          {label}
        </span>
      )}
    </div>
  )
}
