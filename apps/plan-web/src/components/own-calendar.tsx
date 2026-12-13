import { useState, type FormEvent } from "react"
import { toast } from "sonner"
import { OWN_CALENDAR_COLORS, type CalendarView } from "@even/mail-core/calendar-types"
import { Button } from "@even/ui/components/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@even/ui/components/dialog"
import { Input } from "@even/ui/components/input"
import { Label } from "@even/ui/components/label"
import { Spinner } from "@even/ui/components/spinner"
import { cn } from "@even/ui/lib/utils"
import { useI18n } from "@/i18n"
import { errorText } from "@/lib/api"
import { useOwnCalendars } from "@/lib/calendar"

/**
 * Makes an own calendar, or with `calendar` changes its name and colour. New
 * ones take the first colour not used yet.
 */
export function OwnCalendarDialog({
  calendar,
  taken,
  onClose,
}: {
  calendar?: CalendarView
  /** The colours of the other own calendars. */
  taken: string[]
  onClose: () => void
}) {
  const t = useI18n().t.own
  const { create, update } = useOwnCalendars()
  const [name, setName] = useState(calendar?.name ?? "")
  const [color, setColor] = useState<string>(
    calendar?.color ?? OWN_CALENDAR_COLORS.find((candidate) => !taken.includes(candidate)) ?? OWN_CALENDAR_COLORS[0]
  )
  const saving = calendar ? update : create
  const ready = name.trim().length > 0

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!ready || saving.isPending) return
    const fields = { name: name.trim(), color }
    if (calendar) update.mutate({ id: calendar.id, ...fields }, { onSuccess: onClose })
    else
      create.mutate(fields, {
        onSuccess: () => {
          toast.success(t.created(fields.name))
          onClose()
        },
      })
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{calendar ? t.editTitle : t.newTitle}</DialogTitle>
            {!calendar && <DialogDescription>{t.body}</DialogDescription>}
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="own-calendar-name">{t.name}</Label>
            <Input
              id="own-calendar-name"
              autoComplete="off"
              autoFocus
              maxLength={100}
              placeholder={t.namePlaceholder}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <fieldset className="grid gap-1.5">
            <legend className="mb-1.5 text-sm font-medium">{t.color}</legend>
            <div className="plan-swatches" role="radiogroup" aria-label={t.color}>
              {OWN_CALENDAR_COLORS.map((swatch, index) => (
                <button
                  key={swatch}
                  type="button"
                  role="radio"
                  aria-checked={color === swatch}
                  aria-label={t.colorLabel(index + 1)}
                  className={cn("plan-swatch", color === swatch && "is-on")}
                  style={{ ["--swatch" as string]: swatch }}
                  onClick={() => setColor(swatch)}
                />
              ))}
            </div>
          </fieldset>
          {saving.isError && (
            <p role="alert" className="text-sm text-destructive">
              {errorText(saving.error)}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t.cancel}
            </Button>
            <Button type="submit" disabled={!ready || saving.isPending}>
              {saving.isPending && <Spinner />}
              {calendar ? t.save : t.create}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
