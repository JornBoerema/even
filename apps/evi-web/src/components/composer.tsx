import { useImperativeHandle, useRef, useState, type Ref } from "react"
import { ArrowUp02Icon, StopIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { cn } from "@even/ui/lib/utils"
import { useI18n } from "@/i18n"

export type ComposerHandle = { focus: () => void; fill: (text: string) => void }

/** Where you write to Evi: Enter sends, Shift+Enter starts a new line, Escape stops an answer. */
export function Composer({
  ref,
  busy,
  replying,
  onSend,
  onStop,
}: {
  ref?: Ref<ComposerHandle>
  busy: boolean
  /** There is a conversation already. */
  replying: boolean
  onSend: (text: string) => void
  onStop: () => void
}) {
  const { t } = useI18n()
  const [text, setText] = useState("")
  const field = useRef<HTMLTextAreaElement>(null)
  useImperativeHandle(ref, () => ({
    focus: () => field.current?.focus(),
    fill: (value) => {
      setText(value)
      requestAnimationFrame(() => {
        const element = field.current
        if (!element) return
        element.focus()
        element.setSelectionRange(value.length, value.length)
      })
    },
  }))
  const ready = text.trim().length > 0 && !busy
  const send = () => {
    if (!ready) return
    onSend(text.trim())
    setText("")
  }
  return (
    <form
      className="evi-composer"
      onSubmit={(event) => {
        event.preventDefault()
        send()
      }}
      onClick={(event) => {
        // The whole card is the field, not just its text.
        if (event.target === event.currentTarget) field.current?.focus()
      }}
    >
      <textarea
        ref={field}
        value={text}
        rows={1}
        autoFocus
        placeholder={replying ? t.composer.placeholderReply : t.composer.placeholder}
        aria-label={t.composer.placeholder}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            send()
          } else if (event.key === "Escape" && busy) {
            event.preventDefault()
            onStop()
          }
        }}
      />
      <div className="evi-composer-actions">
        {busy ? (
          <button type="button" className="evi-send is-stop" aria-label={t.composer.stop} onClick={onStop}>
            <HugeiconsIcon icon={StopIcon} strokeWidth={2.25} aria-hidden="true" />
          </button>
        ) : (
          <button type="submit" className={cn("evi-send", ready && "is-ready")} aria-label={t.composer.send} disabled={!ready}>
            <HugeiconsIcon icon={ArrowUp02Icon} strokeWidth={2.25} aria-hidden="true" />
          </button>
        )}
      </div>
    </form>
  )
}
