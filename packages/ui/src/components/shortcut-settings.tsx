import * as React from "react"
import { cn } from "cn"

import { Button } from "@even/ui/components/button"
import { SettingsRow, SettingsSection } from "@even/ui/components/settings-dialog"
import {
  comboOf,
  isReservedCombo,
  isShortcutChanged,
  MAX_SHORTCUT_KEYS,
  resetAllShortcuts,
  resetShortcut,
  setShortcut,
  SHORTCUT_GROUPS,
  shortcutConflict,
  shortcutKeys,
  shortcutsIn,
  shortcutWords,
  useShortcutBindings,
  type ShortcutId,
} from "@even/ui/lib/shortcuts"

const TEXTS = {
  en: {
    intro: "Click a key to change it, or + to add one, then press the new key or combination. Kept on this device.",
    resetAll: "Reset all",
    reset: "Reset",
    press: "Press a key…",
    add: (action: string) => `Add a key for: ${action}`,
    hint: "Esc cancels, Backspace removes the key.",
    change: (action: string) => `Change the key for: ${action}`,
    taken: (action: string) => `Already in use for: ${action}.`,
    reserved: "That key keeps its own meaning everywhere.",
  },
  nl: {
    intro: "Klik op een toets om hem te wijzigen, of op + voor een extra toets, en druk dan de nieuwe toets of combinatie in. Bewaard op dit apparaat.",
    resetAll: "Alles terugzetten",
    reset: "Terugzetten",
    press: "Druk een toets…",
    add: (action: string) => `Toets toevoegen voor: ${action}`,
    hint: "Esc annuleert, Backspace haalt de toets weg.",
    change: (action: string) => `Toets wijzigen voor: ${action}`,
    taken: (action: string) => `Al in gebruik voor: ${action}.`,
    reserved: "Die toets houdt overal zijn eigen betekenis.",
  },
}

type Slot = { id: ShortcutId; slot: number }

/**
 * The settings page with every shortcut of the Even apps, each to change: click
 * its key, press another. The same page in every app, in the app's language.
 */
export function ShortcutSettings({ language }: { language: string }) {
  const t = TEXTS[language as keyof typeof TEXTS] ?? TEXTS.en
  const words = shortcutWords(language)
  const bindings = useShortcutBindings()
  const [recording, setRecording] = React.useState<Slot | null>(null)
  /** Why the last key press was not taken, under the row it was for. */
  const [notice, setNotice] = React.useState<{ id: ShortcutId; text: string } | null>(null)

  React.useEffect(() => {
    if (!recording) return
    const keydown = (event: KeyboardEvent) => {
      const combo = comboOf(event)
      // Tab moves on, as everywhere; the field's blur ends the recording.
      if (combo === "tab" || combo === "shift+tab") return
      // Before anything else hears it: the settings must not close on Esc, nor an app act on the key.
      event.preventDefault()
      event.stopImmediatePropagation()
      if (!combo) return
      if (combo === "escape") return setRecording(null)
      if (combo === "backspace" || combo === "delete") {
        setShortcut(recording.id, recording.slot, "")
        setNotice(null)
        return setRecording(null)
      }
      if (isReservedCombo(combo)) return setNotice({ id: recording.id, text: t.reserved })
      const other = shortcutConflict(recording.id, combo)
      if (other) return setNotice({ id: recording.id, text: t.taken(`${words.groups[other.split(".")[0] as keyof typeof words.groups]} · ${words.actions[other]}`) })
      setShortcut(recording.id, recording.slot, combo)
      setNotice(null)
      setRecording(null)
    }
    window.addEventListener("keydown", keydown, true)
    return () => window.removeEventListener("keydown", keydown, true)
  }, [recording, t, words])

  const anyChanged = SHORTCUT_GROUPS.some((group) => shortcutsIn(group).some((id) => isShortcutChanged(id, bindings)))

  return (
    <>
      <div className="flex items-center justify-between gap-4 px-1">
        <p className="text-sm text-muted-foreground">{t.intro}</p>
        <Button
          variant="outline"
          size="sm"
          className="shrink-0"
          disabled={!anyChanged}
          onClick={() => {
            resetAllShortcuts()
            setNotice(null)
          }}
        >
          {t.resetAll}
        </Button>
      </div>
      {SHORTCUT_GROUPS.map((group) => (
        <SettingsSection key={group} title={words.groups[group]}>
          {shortcutsIn(group).map((id) => {
            const active = recording?.id === id
            return (
              <SettingsRow
                key={id}
                title={words.actions[id]}
                footer={
                  (active || notice?.id === id) && (
                    <p className="text-sm text-muted-foreground" role="status">
                      {notice?.id === id ? `${notice.text} ` : ""}
                      {active && t.hint}
                    </p>
                  )
                }
              >
                {isShortcutChanged(id, bindings) && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      resetShortcut(id)
                      setNotice(null)
                      setRecording(null)
                    }}
                  >
                    {t.reset}
                  </Button>
                )}
                {/* Every action alike: its keys, and a + for one more. */}
                {[...bindings[id], ...(bindings[id].length < MAX_SHORTCUT_KEYS ? [""] : [])].map((combo, slot) => {
                  const listening = active && recording.slot === slot
                  return (
                    <button
                      key={slot}
                      type="button"
                      aria-label={combo ? t.change(words.actions[id]) : t.add(words.actions[id])}
                      aria-pressed={listening}
                      onClick={() => {
                        setNotice(null)
                        setRecording(listening ? null : { id, slot })
                      }}
                      onBlur={() => listening && setRecording(null)}
                      className={cn(
                        "inline-flex h-7 min-w-7 items-center justify-center gap-1 rounded-md border bg-background px-2 text-xs transition-colors outline-none hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
                        listening && "border-ring bg-muted text-foreground",
                        !combo && !listening && "border-dashed text-muted-foreground"
                      )}
                    >
                      {listening ? (
                        t.press
                      ) : combo ? (
                        shortcutKeys(combo, language).map((key, index) => (
                          <kbd key={index} className="font-sans font-medium">
                            {key}
                          </kbd>
                        ))
                      ) : (
                        "+"
                      )}
                    </button>
                  )
                })}
              </SettingsRow>
            )
          })}
        </SettingsSection>
      ))}
    </>
  )
}
