import { useState } from "react"
import {
  Add01Icon,
  Alert02Icon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  Calendar03Icon,
  MoreHorizontalIcon,
  StarIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { toast } from "sonner"
import type { CalendarAccountView, CalendarEvent, CalendarView, LinkableMailbox } from "@even/mail-core/calendar-types"
import { Button } from "@even/ui/components/button"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@even/ui/components/alert-dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@even/ui/components/dropdown-menu"
import { cn } from "@even/ui/lib/utils"
import { useShortcutHint } from "@even/ui/lib/shortcuts"
import { ProviderLogo } from "@even/ui/components/social-providers"
import { ShellNewButton, ShellSidebarFoot, ShellSidebarHead } from "@even/ui/components/shell-sidebar"
import { useI18n } from "@/i18n"
import {
  accountColor,
  calendarKey,
  connectCalendar,
  eventKey,
  useDefaultCalendar,
  useIcloudAccounts,
  useMailboxCalendars,
  useOwnCalendars,
} from "@/lib/calendar"
import { BookingLinks } from "@/components/booking-links"
import { OwnCalendarDialog } from "@/components/own-calendar"
import { addMonths, eventSpan, sameDay, startOfMonth, viewDays } from "@/lib/dates"
import { useNow } from "@/components/time-grid"

/** Filled marks weigh more than the app's line icons: smaller and quieter than the names beside them. */
const MARK = "size-3.5 text-muted-foreground"

export function Brand() {
  return (
    <div className="brand">
      <HugeiconsIcon icon={Calendar03Icon} strokeWidth={2.25} className="size-5" aria-hidden="true" />
      <span>
        Even plannen<span className="text-primary">.</span>
      </span>
    </div>
  )
}

/** The month at a glance; a day opens it. Shows its own month, which follows the main view. */
function MiniMonth({ date, days, onPick }: { date: Date; days: Date[]; onPick: (day: Date) => void }) {
  const { t, locale } = useI18n()
  const now = useNow()
  const [shown, setShown] = useState(() => startOfMonth(date))
  const [followed, setFollowed] = useState(date)
  // The main view moved to another month: this follows.
  if (followed !== date) {
    setFollowed(date)
    if (startOfMonth(date).getTime() !== shown.getTime()) setShown(startOfMonth(date))
  }
  const cells = viewDays("month", shown)
  const title = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(shown)
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "narrow" })
  const inView = (day: Date) => days.some((other) => sameDay(other, day))
  return (
    <div className="plan-mini">
      <div className="plan-mini-head">
        <span className="plan-mini-title">{title}</span>
        <Button variant="ghost" size="icon-xs" aria-label={t.shell.previous} onClick={() => setShown(addMonths(shown, -1))}>
          <HugeiconsIcon icon={ArrowLeft01Icon} strokeWidth={2} aria-hidden="true" />
        </Button>
        <Button variant="ghost" size="icon-xs" aria-label={t.shell.next} onClick={() => setShown(addMonths(shown, 1))}>
          <HugeiconsIcon icon={ArrowRight01Icon} strokeWidth={2} aria-hidden="true" />
        </Button>
      </div>
      <div className="plan-mini-grid" role="grid">
        {cells.slice(0, 7).map((day) => (
          <span key={`h${day.getDay()}`} className="plan-mini-weekday" aria-hidden="true">
            {weekday.format(day)}
          </span>
        ))}
        {cells.map((day, index) => {
          // The days in view as one band: rounded only where it starts and ends.
          const column = index % 7
          const shownDay = inView(day)
          return (
            <button
              key={day.toISOString()}
              type="button"
              className={cn(
                "plan-mini-day",
                day.getMonth() !== shown.getMonth() && "is-outside",
                shownDay && "is-in-view",
                shownDay && (column === 0 || !inView(cells[index - 1]!)) && "is-band-start",
                shownDay && (column === 6 || !cells[index + 1] || !inView(cells[index + 1]!)) && "is-band-end",
                sameDay(day, now) && "is-today"
              )}
              aria-label={day.toLocaleDateString(locale, { dateStyle: "full" })}
              onClick={() => onPick(day)}
            >
              <span>{day.getDate()}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

type OwnActions = {
  onNew: () => void
  onEdit: (calendar: CalendarView) => void
  onDelete: (calendar: CalendarView) => void
}

function AccountCalendars({
  account,
  isShown,
  onToggle,
  onConnectApple,
  own,
}: {
  account: CalendarAccountView
  isShown: (calendar: CalendarView) => boolean
  onToggle: (calendar: CalendarView) => void
  onConnectApple: (email?: string) => void
  own: OwnActions
}) {
  const { t: all } = useI18n()
  const t = all.sidebar
  const { disconnect } = useIcloudAccounts()
  const { unlink } = useMailboxCalendars()
  const defaults = useDefaultCalendar()
  // An iCloud account has no sign-in page to return to: its password is asked for here.
  const apple = account.provider === "icloud"
  // The person's own calendars, kept by Even: made and deleted here, never disconnected.
  const mine = account.provider === "even"
  const heading = mine ? t.own : account.email
  const again = () => {
    if (account.provider === "icloud") onConnectApple(account.email)
    else if (account.provider !== "even") void connectCalendar(account.provider)
  }
  return (
    <div className="plan-account">
      <div className="plan-account-email" title={heading}>
        {!mine && <span className="plan-dot" style={{ background: accountColor(account.color) }} aria-hidden="true" />}
        <span className="min-w-0 flex-1 truncate">{heading}</span>
        {mine ? (
          <Button variant="ghost" size="icon-xs" className="plan-account-menu" aria-label={t.newCalendar} title={t.newCalendar} onClick={own.onNew}>
            <HugeiconsIcon icon={Add01Icon} strokeWidth={2} aria-hidden="true" />
          </Button>
        ) : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-xs" className="plan-account-menu" aria-label={t.accountMenu(account.email)}>
              <HugeiconsIcon icon={MoreHorizontalIcon} strokeWidth={2} aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              variant="destructive"
              onSelect={() =>
                apple
                  ? disconnect.mutate(account.id, { onSuccess: () => toast.success(all.connect.disconnected) })
                  : unlink.mutate(account.id, { onSuccess: () => toast.success(all.connect.unlinked) })
              }
            >
              {t.disconnect}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        )}
      </div>
      {account.state === "ok" &&
        account.calendars.map((calendar) => {
          const shown = isShown(calendar)
          const key = calendarKey(account.id, calendar.id)
          const isDefault = defaults.current === key
          return (
            <div key={key} className={cn("plan-calendar-row", mine && "has-menu")}>
              <label className="plan-calendar-toggle">
                <input
                  type="checkbox"
                  className="sr-only"
                  checked={shown}
                  onChange={() => onToggle(calendar)}
                  aria-label={t.show(calendar.name)}
                />
                <span
                  className={cn("plan-check", shown && "is-on")}
                  style={{ ["--event" as string]: calendar.color ?? accountColor(account.color) }}
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1 truncate">{calendar.name}</span>
              </label>
              {calendar.canEdit && (
                <button
                  type="button"
                  className={cn("plan-calendar-default", isDefault && "is-on")}
                  aria-pressed={isDefault}
                  title={isDefault ? t.isDefault : t.makeDefault}
                  aria-label={isDefault ? t.isDefault : t.makeDefault}
                  onClick={() => {
                    if (isDefault) return
                    defaults.choose(calendar)
                    toast.success(t.defaultChosen(calendar.name))
                  }}
                >
                  <HugeiconsIcon icon={StarIcon} strokeWidth={2} aria-hidden="true" />
                </button>
              )}
              {mine && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button type="button" className="plan-calendar-menu" aria-label={t.calendarMenu(calendar.name)}>
                      <HugeiconsIcon icon={MoreHorizontalIcon} strokeWidth={2} aria-hidden="true" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => own.onEdit(calendar)}>{t.editCalendar}</DropdownMenuItem>
                    {account.calendars.length > 1 && (
                      <DropdownMenuItem variant="destructive" onSelect={() => own.onDelete(calendar)}>
                        {t.deleteCalendar}
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          )
        })}
      {(account.state === "needs_access" || account.state === "reauth") && (
        <div className="plan-account-note">
          <p>{apple ? t.newPasswordHint : account.state === "reauth" ? t.reconnectHint : t.allowHint}</p>
          <Button size="xs" variant="outline" onClick={again}>
            {apple ? t.newPassword : account.state === "reauth" ? t.reconnect : t.allow}
          </Button>
        </div>
      )}
      {account.state === "failed" && (
        <p className="plan-account-note">
          <HugeiconsIcon icon={Alert02Icon} strokeWidth={2} className="mr-1 inline size-3.5" aria-hidden="true" />
          {t.failed}
        </p>
      )}
    </div>
  )
}

export function PlanSidebar({
  date,
  days,
  accounts,
  mailboxes,
  invitations,
  isShown,
  onToggle,
  onPickDay,
  onNewEvent,
  onOpenEvent,
  onConnectApple,
  selectedKey,
}: {
  date: Date
  days: Date[]
  accounts: CalendarAccountView[]
  mailboxes: LinkableMailbox[]
  invitations: CalendarEvent[]
  isShown: (calendar: CalendarView) => boolean
  onToggle: (calendar: CalendarView) => void
  onPickDay: (day: Date) => void
  onNewEvent: () => void
  onOpenEvent: (event: CalendarEvent) => void
  onConnectApple: (email?: string) => void
  selectedKey: string | null
}) {
  const { t, locale } = useI18n()
  const newHint = useShortcutHint("plan.new")
  const { link } = useMailboxCalendars()
  const ownCalendars = useOwnCalendars()
  // The dialog for a new own calendar (no calendar) or for changing one, and the one about to be deleted.
  const [editing, setEditing] = useState<{ calendar?: CalendarView } | null>(null)
  const [deleting, setDeleting] = useState<CalendarView | null>(null)
  const ownColors = accounts
    .filter((account) => account.provider === "even")
    .flatMap((account) => account.calendars)
    .filter((calendar) => calendar.id !== editing?.calendar?.id)
    .flatMap((calendar) => (calendar.color ? [calendar.color] : []))
  const own: OwnActions = {
    onNew: () => setEditing({}),
    onEdit: (calendar) => setEditing({ calendar }),
    onDelete: setDeleting,
  }
  const when = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short" })
  return (
    <aside className="list-sidebar plan-sidebar max-lg:hidden!" aria-label={t.shell.sidebar}>
      <ShellSidebarHead fallback={<Brand />}>
        <ShellNewButton label={t.shell.newEvent} shortcut={newHint} onClick={onNewEvent} />
      </ShellSidebarHead>
      <div className="list-navigation sidebar-sections">
        <MiniMonth date={date} days={days} onPick={onPickDay} />
        <section className="sidebar-list-section" aria-labelledby="plan-invitations">
          <div className="sidebar-heading">
            <h2 id="plan-invitations">{t.sidebar.invitations}</h2>
            {invitations.length > 0 && <span className="list-count">{invitations.length}</span>}
          </div>
          <div className="sidebar-section-links">
            {invitations.length === 0 ? (
              <p className="plan-sidebar-empty">{t.sidebar.noInvitations}</p>
            ) : (
              invitations.map((event) => (
                <button
                  key={eventKey(event)}
                  type="button"
                  className={cn("list-link plan-invite", selectedKey === eventKey(event) && "is-selected")}
                  onClick={() => onOpenEvent(event)}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{event.title || t.shell.noTitle}</span>
                    <span className="plan-invite-when">{when.format(eventSpan(event).start)}</span>
                  </span>
                </button>
              ))
            )}
          </div>
        </section>
        <BookingLinks accounts={accounts} />
        <section className="sidebar-list-section" aria-labelledby="plan-calendars">
          <div className="sidebar-heading">
            <h2 id="plan-calendars">{t.sidebar.calendars}</h2>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" className="sidebar-add" aria-label={t.sidebar.addMailbox}>
                  <HugeiconsIcon icon={Add01Icon} strokeWidth={2} aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64">
                <DropdownMenuItem onSelect={own.onNew}>
                  <HugeiconsIcon icon={Add01Icon} strokeWidth={2} className={MARK} aria-hidden="true" />
                  {t.sidebar.newCalendar}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {mailboxes.length > 0 && (
                  <>
                    <DropdownMenuLabel>{t.sidebar.fromMailboxes}</DropdownMenuLabel>
                    {mailboxes.map((mailbox) => (
                      <DropdownMenuItem key={mailbox.id} onSelect={() => link.mutate(mailbox)}>
                        <ProviderLogo provider={mailbox.provider === "gmail" ? "google" : "microsoft"} mono className={MARK} />
                        <span className="min-w-0 flex-1 truncate">{mailbox.email}</span>
                      </DropdownMenuItem>
                    ))}
                    <DropdownMenuSeparator />
                  </>
                )}
                <DropdownMenuLabel>{mailboxes.length > 0 ? t.sidebar.otherAccount : t.sidebar.addMailbox}</DropdownMenuLabel>
                <DropdownMenuItem onSelect={() => void connectCalendar("outlook")}>
                  <ProviderLogo provider="microsoft" mono className={MARK} />
                  {t.sidebar.outlook}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void connectCalendar("gmail")}>
                  <ProviderLogo provider="google" mono className={MARK} />
                  {t.sidebar.gmail}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => onConnectApple()}>
                  <ProviderLogo provider="apple" mono className={MARK} />
                  {t.sidebar.apple}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <div className="plan-accounts">
            {accounts.map((account) => (
              <AccountCalendars
                key={account.id}
                account={account}
                isShown={isShown}
                onToggle={onToggle}
                onConnectApple={onConnectApple}
                own={own}
              />
            ))}
          </div>
        </section>
      </div>
      <ShellSidebarFoot />
      {editing && <OwnCalendarDialog calendar={editing.calendar} taken={ownColors} onClose={() => setEditing(null)} />}
      <AlertDialog open={Boolean(deleting)} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{deleting && t.own.deleteTitle(deleting.name)}</AlertDialogTitle>
            <AlertDialogDescription>{t.own.deleteBody}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t.own.cancel}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() =>
                deleting &&
                ownCalendars.remove.mutate(deleting.id, { onSuccess: () => toast.success(t.own.deleted) })
              }
            >
              {t.own.delete}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </aside>
  )
}
