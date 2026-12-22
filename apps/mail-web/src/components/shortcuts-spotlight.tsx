import { useRef } from "react"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@even/ui/components/command"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@even/ui/components/dialog"
import { shortcutKeys, useShortcutBindings, type ShortcutId } from "@even/ui/lib/shortcuts"
import { TODO_ON } from "@even/ui/lib/switches"
import { useI18n } from "@/i18n"

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform)
const MOD = IS_MAC ? "⌘" : "Ctrl"

/** A shortcut from the settings (`id`), or one that keeps its keys (`keys`). */
type Shortcut = { id?: ShortcutId; keys?: string[]; label: string; run?: () => void }

/**
 * Every key the app knows, searchable, in the spirit of Omarchy's keybindings
 * menu: keys on the left, what they do on the right. Enter runs the ones that
 * make sense from here. The keys are the person's own, where they changed them.
 */
export function ShortcutsSpotlight({
  open,
  onOpenChange,
  onCompose,
  onSearch,
  onSettings,
  onCustomize,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCompose: () => void
  onSearch: () => void
  onSettings: () => void
  /** Opens the settings page where every shortcut can be changed. */
  onCustomize: () => void
}) {
  const { t: strings, language } = useI18n()
  const t = strings.shortcuts
  const bindings = useShortcutBindings()
  const previousFocus = useRef<HTMLElement | null>(null)
  const all: { heading: string; items: Shortcut[] }[] = [
    {
      heading: t.general,
      items: [
        { id: "general.search", label: t.search, run: onSearch },
        { id: "mail.search", label: t.search, run: onSearch },
        { id: "mail.compose", label: t.compose, run: onCompose },
        { id: "general.settings", label: t.settings, run: onSettings },
        { id: "general.sidebar", label: t.sidebar },
        { id: "mail.shortcuts", label: t.shortcuts },
        { keys: ["Esc"], label: t.close },
        { keys: [], label: t.customize, run: onCustomize },
      ],
    },
    {
      heading: t.list,
      items: [
        { id: "mail.next", label: t.next },
        { id: "mail.previous", label: t.previous },
        { id: "mail.select", label: t.select },
        { id: "mail.selectHovered", label: t.selectHovered },
        { id: "mail.selectRange", label: t.selectRange },
        { id: "mail.selectAll", label: t.selectAll },
      ],
    },
    {
      heading: t.conversation,
      items: [
        { id: "mail.reply", label: t.reply },
        { id: "mail.replyAll", label: t.replyAll },
        { id: "mail.forward", label: t.forward },
        { id: "mail.archive", label: t.archive },
        { id: "mail.trash", label: t.trash },
        { id: "mail.inbox", label: t.moveToInbox },
        { id: "mail.spam", label: t.reportSpam },
        { id: "mail.star", label: t.star },
        { id: "mail.snooze", label: t.snooze },
        { id: "mail.unread", label: t.markUnread },
        { id: "mail.pin", label: t.pin },
        ...(TODO_ON ? [{ id: "mail.task" as const, label: t.makeTask }] : []),
      ],
    },
    {
      heading: t.writing,
      items: [
        { id: "general.submit", label: t.send },
        { id: "mail.aiWrite", label: t.aiWrite },
        { keys: [MOD, "B"], label: t.bold },
        { keys: [MOD, "I"], label: t.italic },
        { keys: [MOD, "U"], label: t.underline },
        { keys: [MOD, "K"], label: t.link },
        { keys: ["Esc"], label: t.hideComposer },
      ],
    },
  ]
  // An action whose key was taken away has nothing to show here.
  const groups = all.map((group) => ({
    heading: group.heading,
    items: group.items.flatMap((item) => {
      if (!item.id) return [{ ...item, keys: item.keys ?? [] }]
      const combo = bindings[item.id].find(Boolean)
      return combo ? [{ ...item, keys: shortcutKeys(combo, language) }] : []
    }),
  }))

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (value) previousFocus.current = document.activeElement as HTMLElement
        onOpenChange(value)
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="list-spotlight sm:max-w-2xl"
        style={{ translate: "-50% 0" }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (previousFocus.current?.isConnected) previousFocus.current.focus()
        }}
      >
        <DialogTitle className="sr-only">{t.title}</DialogTitle>
        <DialogDescription className="sr-only">{t.description}</DialogDescription>
        <Command loop>
          <CommandInput aria-label={t.title} placeholder={t.placeholder} autoComplete="off" spellCheck={false} />
          <CommandList aria-label={t.title} className="max-h-[min(520px,60dvh)]!">
            <CommandEmpty>{t.empty}</CommandEmpty>
            {groups.map((group) => (
              <CommandGroup key={group.heading} heading={group.heading}>
                {group.items.map((item) => (
                  <CommandItem
                    key={`${group.heading}-${item.keys.join("+")}-${item.label}`}
                    value={`${group.heading} ${item.label} ${item.keys.join(" ")}`}
                    onSelect={() => {
                      if (!item.run) return
                      onOpenChange(false)
                      item.run()
                    }}
                  >
                    <span className="flex w-40 shrink-0 items-center gap-1 font-mono text-xs tracking-wide uppercase">
                      {item.keys.map((key, index) => (
                        <span key={index} className="flex items-center gap-1">
                          {index > 0 && <span className="text-muted-foreground">+</span>}
                          <kbd className="rounded-md border bg-background px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                            {key}
                          </kbd>
                        </span>
                      ))}
                    </span>
                    <span className="text-muted-foreground" aria-hidden="true">
                      →
                    </span>
                    <span className="spotlight-name">{item.label}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  )
}
