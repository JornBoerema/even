import { useState, type ReactNode } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@even/ui/components/popover";
import { MonthGrid, TimePicker } from "@even/ui/components/date-picker";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@even/ui/components/select";
import { Switch } from "@even/ui/components/switch";
import { Button } from "@even/ui/components/button";
import { cn } from "@even/ui/lib/utils";
import {
  addDays,
  daysBetween,
  localZone,
  repeats,
  todayIn,
  wallClock,
  weekday,
  zonedMoment,
  type Repeat,
} from "@even/todo-core/schedule";
import type { Command, Todo } from "@even/todo-core/workspace";
import { Bell, CalendarIcon, Repeat as RepeatIcon } from "@/components/icons";
import { useI18n } from "@/i18n";

type Run = (command: Command) => Promise<boolean>;
type Schedule = { dueOn: string | null; repeat: Repeat | null; remindTime: string | null };

const today = () => todayIn(localZone());

/** A task's day, repeat and reminder time as this device's clock reads them. */
export function scheduleOf(todo: Todo): Schedule {
  return {
    dueOn: todo.dueOn ?? null,
    repeat: todo.repeat ?? null,
    remindTime: todo.remindAt ? wallClock(new Date(todo.remindAt), localZone()).time : null,
  };
}

/** Before today and not done yet. */
export const isOverdue = (todo: Todo) => !!todo.dueOn && !todo.completed && todo.dueOn < today();

/** "Today", "Tomorrow", "Friday", or "12 Jan" (with the year when it isn't this one). */
export function useDayLabel() {
  const { t: { schedule: t }, locale } = useI18n();
  return (day: string) => {
    const now = today();
    const diff = daysBetween(now, day);
    if (diff === 0) return t.today;
    if (diff === 1) return t.tomorrow;
    if (diff === -1) return t.yesterday;
    const date = new Date(`${day}T12:00:00`);
    const text =
      diff > 1 && diff < 7
        ? new Intl.DateTimeFormat(locale, { weekday: "long" }).format(date)
        : new Intl.DateTimeFormat(locale, {
            day: "numeric",
            month: "short",
            ...(day.slice(0, 4) !== now.slice(0, 4) ? { year: "numeric" } : {}),
          }).format(date);
    return text.charAt(0).toUpperCase() + text.slice(1);
  };
}

/** A time "HH:MM" as this language writes it. */
function useTimeLabel() {
  const { locale } = useI18n();
  return (time: string) => {
    const [hours, minutes] = time.split(":").map(Number);
    return new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }).format(new Date(2000, 0, 1, hours, minutes));
  };
}

/** The day, a repeat mark and the reminder's time: one quiet line, red when it is late. */
export function DueChip({ todo, className }: { todo: Todo; className?: string }) {
  const { t: { schedule: t } } = useI18n();
  const dayLabel = useDayLabel();
  const timeLabel = useTimeLabel();
  if (!todo.dueOn) return null;
  const { remindTime } = scheduleOf(todo);
  const overdue = isOverdue(todo);
  const label = dayLabel(todo.dueOn);
  return (
    <span className={cn("due-chip", overdue && "is-overdue", todo.dueOn === today() && !todo.completed && "is-today", className)}>
      <CalendarIcon aria-hidden="true" />
      <span>{label}</span>
      <span className="sr-only">{t.due(label, overdue)}</span>
      {todo.repeat && (
        <span className="due-chip-part" title={t.repeats[todo.repeat]}>
          <RepeatIcon aria-hidden="true" />
          <span className="sr-only">{t.repeats[todo.repeat]}</span>
        </span>
      )}
      {remindTime && (
        <span className="due-chip-part" title={t.reminderOn(timeLabel(remindTime))}>
          <Bell aria-hidden="true" />
          <span>{timeLabel(remindTime)}</span>
        </span>
      )}
    </span>
  );
}

/** The next whole hour today, or nine in the morning. */
function defaultTime(day: string) {
  if (day !== today()) return "09:00";
  const hour = new Date().getHours() + 1;
  return hour < 9 ? "09:00" : hour > 23 ? "23:00" : `${String(hour).padStart(2, "0")}:00`;
}

function askToNotify() {
  if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "default")
    void Notification.requestPermission();
}

/**
 * When a task is due, how it repeats and when to be reminded, in one panel that
 * opens from `children`. Every pick saves at once, as the rest of the app does.
 */
export function SchedulePopover({
  todo,
  run,
  disabled,
  canRemind = true,
  align = "start",
  children,
}: {
  todo: Todo;
  run: Run;
  disabled?: boolean;
  /** Reminders ring a member; someone with only a link can't set one. */
  canRemind?: boolean;
  align?: "start" | "end";
  children: ReactNode;
}) {
  const { t: { schedule: t }, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const current = scheduleOf(todo);
  const now = today();
  const set = (patch: Partial<Schedule>) => {
    const next = { ...current, ...patch };
    // Repeating and reminding go from a day; picking one without sets today.
    if (!next.dueOn && (next.repeat || next.remindTime)) next.dueOn = now;
    if (!next.dueOn) Object.assign(next, { repeat: null, remindTime: null });
    void run({ type: "schedule-todo", id: todo.id, ...next, timeZone: localZone() });
  };
  const nextMonday = addDays(now, ((8 - weekday(now)) % 7) || 7);
  const quick = [
    { label: t.today, day: now },
    { label: t.tomorrow, day: addDays(now, 1) },
    { label: t.nextWeek, day: nextMonday },
  ];
  const past =
    !!current.dueOn && !!current.remindTime && zonedMoment(current.dueOn, current.remindTime, localZone()).getTime() < Date.now();
  const blocked = typeof window !== "undefined" && "Notification" in window && Notification.permission === "denied";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild disabled={disabled}>
        {children}
      </PopoverTrigger>
      <PopoverContent align={align} className="schedule-panel" aria-label={t.planFor(todo.title)}>
        <div className="schedule-quick">
          {quick.map(({ label, day }) => (
            <button key={label} type="button" className={cn("schedule-quick-option", current.dueOn === day && "is-selected")}
              onClick={() => set({ dueOn: day })}>
              {label}
            </button>
          ))}
        </div>
        <MonthGrid value={current.dueOn ?? ""} locale={locale} onPick={(day) => set({ dueOn: day })} />
        <div className="schedule-field is-first">
          <span className="schedule-field-label"><RepeatIcon aria-hidden="true" />{t.repeat}</span>
          <Select value={current.repeat ?? "none"} onValueChange={(value) => set({ repeat: value === "none" ? null : (value as Repeat) })}>
            <SelectTrigger size="sm" className="min-w-36" aria-label={t.repeat}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">{t.repeats.none}</SelectItem>
              {repeats.map((repeat) => <SelectItem key={repeat} value={repeat}>{t.repeats[repeat]}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        {current.repeat && <p className="schedule-help">{t.repeatsHelp}</p>}
        {canRemind && <>
          <div className="schedule-field">
            <label className="schedule-field-label" htmlFor={`remind-${todo.id}`}><Bell aria-hidden="true" />{t.reminder}</label>
            <Switch id={`remind-${todo.id}`} size="sm" checked={!!current.remindTime}
              onCheckedChange={(on) => {
                if (on) askToNotify();
                set({ remindTime: on ? defaultTime(current.dueOn ?? now) : null });
              }} />
          </div>
          {current.remindTime && (
            <div className="schedule-field">
              <span className="schedule-field-label is-sub">{t.reminderAt}</span>
              <TimePicker value={current.remindTime} locale={locale} aria-label={t.reminderAt} className="w-28"
                onChange={(remindTime) => set({ remindTime })} />
            </div>
          )}
          {current.remindTime && past && <p className="schedule-help">{t.reminderPast}</p>}
          {current.remindTime && blocked && <p className="schedule-help">{t.notificationsBlocked}</p>}
        </>}
        {current.dueOn && (
          <Button variant="ghost" size="sm" className="schedule-clear" onClick={() => { set({ dueOn: null }); setOpen(false); }}>
            {t.clear}
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}
