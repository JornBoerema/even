import { useEffect, useRef, useState } from "react"
import { Delete02Icon, MoreHorizontalIcon, PencilEdit02Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@even/ui/components/dropdown-menu"
import { EviIcon } from "@even/ui/components/evi"
import { ShellNewButton, ShellSidebarFoot, ShellSidebarHead } from "@even/ui/components/shell-sidebar"
import { useShortcutHint } from "@even/ui/lib/shortcuts"
import { cn } from "@even/ui/lib/utils"
import { useI18n } from "@/i18n"
import { useReply, type ChatSummary } from "@/lib/chats"

export function Brand() {
  return (
    <div className="brand">
      <EviIcon className="size-5" aria-hidden="true" />
      <span>
        Evi<span className="text-primary">.</span>
      </span>
    </div>
  )
}

type Group = { label: string; chats: ChatSummary[] }

/** Today, yesterday, the past week and month, then the rest: as most chat apps do. */
function groupByDay(chats: ChatSummary[], t: ReturnType<typeof useI18n>["t"]["shell"]): Group[] {
  const midnight = new Date()
  midnight.setHours(0, 0, 0, 0)
  const day = 86_400_000
  const bounds: [number, string][] = [
    [midnight.getTime(), t.today],
    [midnight.getTime() - day, t.yesterday],
    [midnight.getTime() - 7 * day, t.week],
    [midnight.getTime() - 30 * day, t.month],
    [-Infinity, t.older],
  ]
  const groups: Group[] = bounds.map(([, label]) => ({ label, chats: [] }))
  for (const chat of chats) {
    const time = new Date(chat.updatedAt).getTime()
    groups[bounds.findIndex(([from]) => time >= from)]!.chats.push(chat)
  }
  return groups.filter((group) => group.chats.length)
}

function ChatLink({
  chat,
  selected,
  isNew,
  onOpen,
  onRename,
  onDelete,
}: {
  chat: ChatSummary
  selected: boolean
  isNew: boolean
  onOpen: () => void
  onRename: (title: string) => void
  onDelete: () => void
}) {
  const { t } = useI18n()
  const reply = useReply(chat.id)
  const busy = reply?.status === "waiting" || reply?.status === "writing"
  const [editing, setEditing] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (editing) input.current?.select()
  }, [editing])

  if (editing)
    return (
      <form
        className="evi-chat-link is-editing"
        onSubmit={(event) => {
          event.preventDefault()
          const title = input.current?.value.trim()
          if (title && title !== chat.title) onRename(title)
          setEditing(false)
        }}
      >
        <input
          ref={input}
          defaultValue={chat.title}
          aria-label={t.shell.rename}
          maxLength={200}
          onBlur={(event) => event.currentTarget.form?.requestSubmit()}
          onKeyDown={(event) => {
            if (event.key === "Escape") setEditing(false)
          }}
        />
      </form>
    )

  return (
    <div className={cn("evi-chat-link", selected && "is-selected", isNew && "is-new")}>
      <button type="button" className="evi-chat-open" aria-current={selected ? "page" : undefined} onClick={onOpen}>
        {/* Re-keyed on a new title, so Evi's name for it fades in. */}
        <span key={chat.title} className="evi-chat-title">
          {chat.title}
        </span>
        {busy && <span className="evi-chat-busy" aria-hidden="true" />}
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className="evi-chat-more" aria-label={t.shell.more}>
            <HugeiconsIcon icon={MoreHorizontalIcon} strokeWidth={2} aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-44">
          <DropdownMenuItem onSelect={() => setEditing(true)}>
            <HugeiconsIcon icon={PencilEdit02Icon} strokeWidth={2} aria-hidden="true" />
            {t.shell.rename}
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={onDelete}>
            <HugeiconsIcon icon={Delete02Icon} strokeWidth={2} aria-hidden="true" />
            {t.shell.delete}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

export function EviSidebar({
  chats,
  loading,
  activeId,
  onNew,
  onOpen,
  onRename,
  onDelete,
}: {
  chats: ChatSummary[]
  loading: boolean
  activeId: string | null
  onNew: () => void
  onOpen: (id: string) => void
  onRename: (id: string, title: string) => void
  onDelete: (id: string) => void
}) {
  const { t } = useI18n()
  const newHint = useShortcutHint("evi.new")
  // Conversations that turn up after the list first showed slide in; the first ones don't.
  const known = useRef<Set<string> | null>(null)
  if (known.current === null && !loading) known.current = new Set(chats.map((chat) => chat.id))
  const groups = groupByDay(chats, t.shell)
  return (
    <aside className="list-sidebar evi-sidebar max-lg:hidden!" aria-label={t.shell.sidebar}>
      <ShellSidebarHead fallback={<Brand />}>
        <ShellNewButton label={t.shell.newChat} shortcut={newHint} selected={activeId === null} onClick={onNew} />
      </ShellSidebarHead>
      <nav className="list-navigation evi-chats scroll-fade" aria-label={t.shell.sidebar}>
        {!loading && chats.length === 0 && (
          <div className="evi-sidebar-empty">
            {/* Where the conversations will be: a faint outline of the list to come. */}
            <div className="evi-empty-ghosts" aria-hidden="true">
              <span />
              <span />
              <span />
            </div>
            <p className="evi-empty-title">{t.shell.emptyTitle}</p>
            <p className="evi-empty-body">{t.shell.empty}</p>
            {newHint && (
              <p className="evi-empty-hint">
                {t.shell.emptyHint} <kbd>{newHint}</kbd>
              </p>
            )}
          </div>
        )}
        {groups.map((group) => (
          <section key={group.label} className="evi-chat-group">
            <h2 className="sidebar-heading">{group.label}</h2>
            {group.chats.map((chat) => (
              <ChatLink
                key={chat.id}
                chat={chat}
                selected={chat.id === activeId}
                isNew={known.current !== null && !known.current.has(chat.id)}
                onOpen={() => onOpen(chat.id)}
                onRename={(title) => onRename(chat.id, title)}
                onDelete={() => onDelete(chat.id)}
              />
            ))}
          </section>
        ))}
      </nav>
      <ShellSidebarFoot />
    </aside>
  )
}
