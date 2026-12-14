import { useEffect, useState } from "react"
import { toast } from "sonner"
import { Button } from "@even/ui/components/button"
import { Spinner } from "@even/ui/components/spinner"
import type { VaultItem } from "@even/vault-core/items"
import { RecoveryKeySheet, Setup, Unlock } from "@/components/gate"
import { blank, ItemDetail, ItemEditor, ItemList } from "@/components/items"
import { Security } from "@/components/security"
import { inView, VaultSidebar, type View } from "@/components/sidebar"
import { useI18n } from "@/i18n"
import { authClient } from "@/lib/auth-client"
import { load, refresh, touch, useVault } from "@/lib/store"

type Editing = { id: string | null; start: VaultItem }

export function Root() {
  const { t } = useI18n()
  const session = authClient.useSession()
  const user = session.data?.user
  const vault = useVault()
  const [view, setView] = useState<View>("all")
  const [selected, setSelected] = useState<string | null>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
  // A recovery key to show: `fresh` ones must be kept before going on.
  const [shownKey, setShownKey] = useState<{ key: string; fresh: boolean } | null>(null)

  useEffect(() => {
    if (user?.id) void load(user.id)
  }, [user?.id])

  // Another device may have changed something: read again when the window comes back.
  useEffect(() => {
    const focus = () => void refresh().catch(() => {})
    window.addEventListener("focus", focus)
    return () => window.removeEventListener("focus", focus)
  }, [])

  // Nothing of an open vault stays on screen once it locks.
  const open = vault.status === "open"
  useEffect(() => {
    if (open) return
    setSelected(null)
    setEditing(null)
    setView("all")
    // "Password copied" and the like go too.
    toast.dismiss()
    setShownKey((shown) => (shown?.fresh ? shown : null))
  }, [open])

  const entries = open ? vault.entries : null
  const shown = entries?.filter((entry) => inView(entry, view)) ?? []
  const current = entries?.find((entry) => entry.id === selected) ?? null

  const body = () => {
    if (shownKey)
      return <RecoveryKeySheet recoveryKey={shownKey.key} email={user?.email ?? ""} confirm={shownKey.fresh} onDone={() => setShownKey(null)} />
    if (vault.status === "loading" || session.isPending)
      return (
        <div className="vault-center">
          <Spinner />
        </div>
      )
    if (vault.status === "failed")
      return (
        <div className="vault-center">
          <p>{t.shell.failed}</p>
          <Button variant="outline" onClick={() => user && load(user.id)}>
            {t.shell.retry}
          </Button>
        </div>
      )
    if (vault.status === "none") return <Setup onRecoveryKey={(key) => setShownKey({ key, fresh: true })} />
    if (vault.status === "locked") return <Unlock onRecoveryKey={(key) => setShownKey({ key, fresh: true })} />
    if (view === "security") return <Security onShowKey={(key, fresh) => setShownKey({ key, fresh })} />
    return (
      <div className="vault-columns">
        <ItemList
          entries={shown}
          selected={editing ? editing.id : selected}
          bin={view === "bin"}
          onSelect={(id) => {
            setEditing(null)
            setSelected(id)
          }}
        />
        <div className="vault-pane scroll-fade">
          {editing ? (
            <ItemEditor
              key={editing.id ?? "new"}
              entry={editing.id ? current : null}
              start={editing.start}
              onCancel={() => setEditing(null)}
              onDone={(saved) => {
                setEditing(null)
                setSelected(saved.id)
              }}
            />
          ) : current ? (
            <ItemDetail
              key={current.id}
              entry={current}
              onEdit={() => current.item && setEditing({ id: current.id, start: current.item })}
              onGone={() => setSelected(null)}
            />
          ) : (
            <div className="vault-center">
              <p>{t.list.select}</p>
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="workspace-shell vault-shell max-lg:grid-cols-[minmax(0,1fr)]!" onPointerDown={touch} onKeyDown={touch}>
      <VaultSidebar
        entries={shownKey ? null : entries}
        view={view}
        onView={(next) => {
          setView(next)
          setEditing(null)
          setSelected(null)
        }}
        onNew={(type) => {
          if (view === "bin" || view === "security") setView("all")
          setSelected(null)
          setEditing({ id: null, start: blank(type) })
        }}
      />
      <main className="vault-main">
        <section className="floating-panel vault-panel">{body()}</section>
      </main>
    </div>
  )
}
