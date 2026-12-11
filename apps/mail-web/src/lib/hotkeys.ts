import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react"
import { isShortcut, shortcutOf, type ShortcutId } from "@even/ui/lib/shortcuts"

/** Holding these walks the list; every other shortcut acts once per press. */
const REPEATABLE = new Set<ShortcutId>(["mail.next", "mail.previous"])

const layerOpen = () =>
  document.querySelector("[role=dialog],[role=alertdialog],[role=menu],[role=listbox]") !== null

type Bindings = Partial<Record<ShortcutId, (event: KeyboardEvent) => void>> & {
  /** Escape keeps its key: it is no shortcut to change. */
  Escape?: (event: KeyboardEvent) => void
}

/**
 * The app's shortcuts by what they do; which key that is, the person chooses in the
 * settings. Inactive while a dialog or menu is open, and plain keys while typing.
 */
export function useHotkeys(bindings: Bindings) {
  const latest = useRef(bindings)
  useEffect(() => {
    latest.current = bindings
  })
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const { Escape, ...actions } = latest.current
      if (event.key === "Escape") {
        // Escape types nothing, and other layers such as the composer listen for it too.
        const plain = !(event.metaKey || event.ctrlKey || event.altKey || event.repeat)
        const typing = event.target instanceof HTMLElement && event.target.closest("input,textarea,select,[contenteditable]")
        if (Escape && plain && !typing && !layerOpen()) Escape(event)
        return
      }
      const id = shortcutOf(event, Object.keys(actions) as ShortcutId[])
      if (!id || (event.repeat && !REPEATABLE.has(id)) || layerOpen()) return
      // Otherwise the key would also land in a box this shortcut just focused.
      event.preventDefault()
      actions[id]?.(event)
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [])
}

/** The send key (⌘/Ctrl+Enter unless changed) sends the form from any of its fields. */
export function sendOnModEnter(event: ReactKeyboardEvent<HTMLFormElement>) {
  if (!isShortcut(event, "general.submit")) return
  event.preventDefault()
  event.currentTarget.requestSubmit()
}

/** ⌘J / Ctrl+J, unless changed, opens writing with Evi in a composer. */
export const isAiWriteKey = (event: ReactKeyboardEvent) => isShortcut(event, "mail.aiWrite")
