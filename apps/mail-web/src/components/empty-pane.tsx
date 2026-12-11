import { shortcutKeys, useShortcutBindings, type ShortcutId } from "@even/ui/lib/shortcuts"
import { useI18n } from "@/i18n"
import { useUnread } from "@/lib/mail"

function Keys({ keys }: { keys: string[] }) {
  return (
    <span className="flex gap-1">
      {keys.map((key, index) => (
        <kbd
          key={index}
          className="inline-flex h-5 min-w-5 items-center justify-center rounded-md border bg-background px-1.5 font-sans text-[11px] font-medium text-foreground"
        >
          {key}
        </kbd>
      ))}
    </span>
  )
}

/**
 * The reading pane with nothing open: where the day stands, and the keys that
 * move through mail fastest. No illustration, in keeping with the rest.
 */
export function EmptyPane() {
  return <EmptyPaneView unread={useUnread(true).data?.count} />
}

/** The same, without asking for the count: also while the app itself still loads. */
export function EmptyPaneView({ unread }: { unread?: number }) {
  const { t: strings, locale, language } = useI18n()
  const bindings = useShortcutBindings()
  const keys = (...ids: ShortcutId[]) =>
    ids.flatMap((id) => {
      const combo = bindings[id].find(Boolean)
      return combo ? shortcutKeys(combo, language) : []
    })
  const t = strings.emptyPane
  const today = new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long" }).format(new Date())
  const shortcuts = [
    { keys: keys("mail.next", "mail.previous"), label: t.browse },
    { keys: keys("mail.compose"), label: t.compose },
    { keys: keys("general.search"), label: t.search },
    { keys: keys("mail.archive"), label: t.archive },
  ].filter((shortcut) => shortcut.keys.length > 0)
  return (
    <div className="flex h-full flex-col items-center justify-center px-6">
      <div className="flex w-full max-w-xs flex-col gap-6">
        <div className="flex flex-col gap-1">
          <p className="text-xl font-semibold tracking-tight first-letter:uppercase">{today}</p>
          <p className="text-sm text-muted-foreground">
            {unread === undefined ? " " : unread === 0 ? t.allRead : t.unread(unread.toLocaleString(locale))}
          </p>
        </div>
        <ul className="flex flex-col gap-2.5 border-t pt-5 text-sm text-muted-foreground" aria-label={t.shortcuts}>
          {shortcuts.map((shortcut) => (
            <li key={shortcut.label} className="flex items-center justify-between gap-4">
              <span>{shortcut.label}</span>
              <Keys keys={shortcut.keys} />
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
