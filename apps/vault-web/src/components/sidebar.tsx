import {
  ApiIcon,
  CreditCardIcon,
  Database01Icon,
  Delete02Icon,
  GridViewIcon,
  LockPasswordIcon,
  Login03Icon,
  Note01Icon,
  SecurityCheckIcon,
  SquareLock02Icon,
  StarIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@even/ui/components/dropdown-menu"
import { ShellNewButton, ShellSidebarFoot, ShellSidebarHead } from "@even/ui/components/shell-sidebar"
import { cn } from "@even/ui/lib/utils"
import type { VaultItem } from "@even/vault-core/items"
import { useI18n } from "@/i18n"
import { lock, type Entry } from "@/lib/store"

export type View = "all" | "favorites" | "login" | "note" | "card" | "bin" | "security"

export const TYPE_ICONS: Record<VaultItem["type"], IconSvgElement> = {
  login: Login03Icon,
  note: Note01Icon,
  card: CreditCardIcon,
  password: LockPasswordIcon,
  api: ApiIcon,
  database: Database01Icon,
}

const VIEWS: { id: View; icon: IconSvgElement }[] = [
  { id: "all", icon: GridViewIcon },
  { id: "favorites", icon: StarIcon },
  { id: "login", icon: Login03Icon },
  { id: "note", icon: Note01Icon },
  { id: "card", icon: CreditCardIcon },
]

/** The entries a view shows. An item that can't be opened shows under "All items", so it is never out of sight. */
export function inView(entry: Entry, view: View) {
  if (view === "bin") return entry.deletedAt !== null
  if (entry.deletedAt !== null) return false
  if (view === "all") return true
  if (view === "favorites") return entry.item?.favorite === true
  return entry.item?.type === view
}

export function Brand() {
  return (
    <div className="brand">
      <HugeiconsIcon icon={SquareLock02Icon} strokeWidth={2} className="size-5" aria-hidden="true" />
      <span>
        Even inloggen<span className="text-primary">.</span>
      </span>
    </div>
  )
}

export function VaultSidebar({
  entries,
  view,
  onView,
  onNew,
}: {
  /** Null while the vault is closed: the sidebar then only switches apps. */
  entries: Entry[] | null
  view: View
  onView: (view: View) => void
  onNew: (type: VaultItem["type"]) => void
}) {
  const { t } = useI18n()
  const count = (id: View) => entries?.filter((entry) => inView(entry, id)).length ?? 0
  const link = (id: View, icon: IconSvgElement) => (
    <button
      key={id}
      type="button"
      className={cn("list-link", view === id && "is-selected")}
      aria-current={view === id ? "page" : undefined}
      onClick={() => onView(id)}
    >
      <HugeiconsIcon icon={icon} strokeWidth={2} className="size-4" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{t.nav[id]}</span>
      {id !== "security" && count(id) > 0 && <span className="vault-count">{count(id)}</span>}
    </button>
  )
  return (
    <aside className="list-sidebar vault-sidebar max-lg:hidden!" aria-label={t.shell.sidebar}>
      <ShellSidebarHead fallback={<Brand />}>
        {entries && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <ShellNewButton label={t.shell.newItem} />
            </DropdownMenuTrigger>
            {/* The new item's title takes the cursor; the menu must not take it back to its button. */}
            <DropdownMenuContent align="start" className="w-48" onCloseAutoFocus={(event) => event.preventDefault()}>
              {(["login", "note", "card"] as const).map((type) => (
                <DropdownMenuItem key={type} onSelect={() => onNew(type)}>
                  <HugeiconsIcon icon={TYPE_ICONS[type]} strokeWidth={2} aria-hidden="true" />
                  {t.types[type]}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </ShellSidebarHead>
      <nav className="list-navigation vault-nav scroll-fade" aria-label={t.shell.sidebar}>
        {entries && (
          <>
            {VIEWS.map((item) => link(item.id, item.icon))}
            <div className="vault-nav-gap" />
            {link("bin", Delete02Icon)}
            {link("security", SecurityCheckIcon)}
            <button type="button" className="list-link is-ghost" onClick={lock}>
              <HugeiconsIcon icon={SquareLock02Icon} strokeWidth={2} className="size-4" aria-hidden="true" />
              <span>{t.shell.lock}</span>
            </button>
          </>
        )}
      </nav>
      <ShellSidebarFoot />
    </aside>
  )
}
