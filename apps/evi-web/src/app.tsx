import { useEffect, useState } from "react"
import { useNavigate, useSearchParams } from "react-router"
import { toast } from "sonner"
import { Button } from "@even/ui/components/button"
import { useAppSwitcher } from "@even/ui/components/app-switcher"
import { shortcutOf } from "@even/ui/lib/shortcuts"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@even/ui/components/empty"
import { EviFace } from "@/components/face"
import { Conversation } from "@/components/conversation"
import { EviSidebar } from "@/components/sidebar"
import { useI18n } from "@/i18n"
import { ApiError } from "@/lib/api"
import { useChats, useDeleteChat, useRenameChat } from "@/lib/chats"

/** Evi comes with Even mailen: the same invitation or subscription lets you in. */
function NoAccess() {
  const { t } = useI18n()
  const switcher = useAppSwitcher()
  return (
    <Empty className="evi-no-access">
      <EmptyHeader>
        <EviFace className="mb-2 size-11" />
        <EmptyTitle>{t.access.title}</EmptyTitle>
        <EmptyDescription>{t.access.body}</EmptyDescription>
      </EmptyHeader>
      {switcher && (
        <EmptyContent>
          <Button onClick={() => switcher.onSelect("mail")}>{t.access.openMail}</Button>
        </EmptyContent>
      )}
    </Empty>
  )
}

const isNoAccess = (error: unknown) => error instanceof ApiError && error.status === 403 && Boolean(error.body?.noAccess)

export function Root() {
  const { t } = useI18n()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const chatId = params.get("chat")
  const chats = useChats()
  const rename = useRenameChat()
  const remove = useDeleteChat()

  // A new conversation has its id before its first message, so the view stays
  // the same one when the address starts naming it.
  const [draft, setDraft] = useState(() => crypto.randomUUID())
  const [draftUsed, setDraftUsed] = useState(false)
  if (!chatId && draftUsed) {
    setDraft(crypto.randomUUID())
    setDraftUsed(false)
  }
  const id = chatId ?? draft

  const startNew = () => {
    setDraft(crypto.randomUUID())
    setDraftUsed(false)
    navigate("/")
  }

  // Which key starts one, the person chooses in the settings (C by default).
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.repeat || (event.target instanceof HTMLElement && event.target.closest("[role=dialog], [role=menu]"))) return
      if (shortcutOf(event, ["evi.new"]) !== "evi.new") return
      event.preventDefault()
      startNew()
    }
    window.addEventListener("keydown", keydown)
    return () => window.removeEventListener("keydown", keydown)
  })

  return (
    <div className="workspace-shell evi-shell max-lg:grid-cols-[minmax(0,1fr)]!">
      <EviSidebar
        chats={chats.data ?? []}
        loading={chats.isPending}
        activeId={chatId}
        onNew={startNew}
        onOpen={(open) => open !== chatId && navigate(`/?chat=${open}`)}
        onRename={(chat, title) => rename.mutate({ id: chat, title })}
        onDelete={(chat) => {
          remove.mutate(chat, { onSuccess: () => toast.success(t.shell.deleted) })
          if (chat === chatId) startNew()
        }}
      />
      <main className="evi-main">
        <section className="floating-panel evi-panel">
          {isNoAccess(chats.error) ? (
            <NoAccess />
          ) : (
            <Conversation
              key={id}
              id={id}
              isNew={!chatId}
              onStarted={(started) => {
                setDraftUsed(true)
                navigate(`/?chat=${started}`)
              }}
              onNew={startNew}
            />
          )}
        </section>
      </main>
    </div>
  )
}
