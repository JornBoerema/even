import { useState } from "react"
import { Add01Icon, MoreHorizontalIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { toast } from "sonner"
import type { BookingLinkView } from "@even/mail-core/booking"
import type { CalendarAccountView } from "@even/mail-core/calendar-types"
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
import { Button } from "@even/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@even/ui/components/dropdown-menu"
import { cn } from "@even/ui/lib/utils"
import { BookingLinkDialog, copyBookingLink } from "@/components/booking-link"
import { useI18n } from "@/i18n"
import { useBookingLinkActions, useBookingLinks } from "@/lib/booking"

/**
 * The sidebar's booking links: each a page where others pick a time. A click
 * copies its address, which is what one mostly wants of it; the menu has the rest.
 */
export function BookingLinks({ accounts }: { accounts: CalendarAccountView[] }) {
  const t = useI18n().t.booking
  // Without a calendar to put appointments in, there is nothing to offer yet.
  const ready = accounts.some((account) => account.calendars.some((calendar) => calendar.canEdit))
  const links = useBookingLinks(ready).data?.links ?? []
  const { remove } = useBookingLinkActions()
  const [editing, setEditing] = useState<{ link?: BookingLinkView } | null>(null)
  const [deleting, setDeleting] = useState<BookingLinkView | null>(null)
  if (!ready) return null
  return (
    <section className="sidebar-list-section" aria-labelledby="plan-booking-links">
      <div className="sidebar-heading">
        <h2 id="plan-booking-links">{t.section}</h2>
        <Button variant="ghost" size="icon-sm" className="sidebar-add" aria-label={t.add} title={t.add} onClick={() => setEditing({})}>
          <HugeiconsIcon icon={Add01Icon} strokeWidth={2} aria-hidden="true" />
        </Button>
      </div>
      <div className="sidebar-section-links">
        {links.length === 0 ? (
          <button type="button" className="plan-sidebar-empty plan-booking-first" onClick={() => setEditing({})}>
            {t.empty}
          </button>
        ) : (
          links.map((link) => (
            <div key={link.id} className="plan-booking-row">
              <button
                type="button"
                className={cn("list-link plan-invite", !link.active && "is-off")}
                title={t.copy}
                onClick={() => void copyBookingLink(link.url, t.copied)}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{link.name}</span>
                  <span className="plan-invite-when">{link.active ? t.minutes(link.duration) : t.off}</span>
                </span>
              </button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" className="plan-calendar-menu" aria-label={t.menu(link.name)}>
                    <HugeiconsIcon icon={MoreHorizontalIcon} strokeWidth={2} aria-hidden="true" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => void copyBookingLink(link.url, t.copied)}>{t.copy}</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => window.open(link.url, "_blank")}>{t.open}</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setEditing({ link })}>{t.edit}</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(link)}>
                    {t.delete}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          ))
        )}
      </div>
      {editing && <BookingLinkDialog link={editing.link} accounts={accounts} onClose={() => setEditing(null)} />}
      <AlertDialog open={Boolean(deleting)} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{deleting && t.deleteTitle(deleting.name)}</AlertDialogTitle>
            <AlertDialogDescription>{t.deleteBody}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t.cancel}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => deleting && remove.mutate(deleting.id, { onSuccess: () => toast.success(t.deleted) })}
            >
              {t.delete}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
