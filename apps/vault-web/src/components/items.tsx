import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react"
import {
  Add01Icon,
  ArrowTurnBackwardIcon,
  Cancel01Icon,
  Copy01Icon,
  Delete02Icon,
  LinkSquare02Icon,
  PencilEdit02Icon,
  Search01Icon,
  StarIcon,
  ViewIcon,
  ViewOffIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { toast } from "sonner"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@even/ui/components/alert-dialog"
import { Button } from "@even/ui/components/button"
import { Input } from "@even/ui/components/input"
import { Spinner } from "@even/ui/components/spinner"
import { Textarea } from "@even/ui/components/textarea"
import { cn } from "@even/ui/lib/utils"
import type { VaultItem } from "@even/vault-core/items"
import { parseTotp, totpCode } from "@even/vault-core/totp"
import { useI18n } from "@/i18n"
import { errorText } from "@/lib/api"
import { copySecret } from "@/lib/clipboard"
import { ConflictError, remove, restore, save, trash, type Entry } from "@/lib/store"
import { GeneratorButton } from "./generator"
import { TYPE_ICONS } from "./sidebar"

/** An empty item of a kind, to fill in. */
export function blank(type: VaultItem["type"]): VaultItem {
  const base = { title: "", notes: "", fields: [], favorite: false, group: "" }
  if (type === "login") return { type, ...base, username: "", password: "", urls: [""], totp: "", passkeys: [], history: [] }
  if (type === "card") return { type, ...base, holder: "", number: "", expiry: "", code: "", pin: "" }
  return { type, ...base }
}

/** The line under an item's title in the list. */
function subtitle(item: VaultItem) {
  if (item.type === "login") return item.username || hostOf(item.urls[0] ?? "")
  if (item.type === "card") return item.number ? `•••• ${item.number.replace(/\s/g, "").slice(-4)}` : item.holder
  return item.notes.split("\n")[0] ?? ""
}

/** A web address to open, or null: only http(s), so a stored "javascript:" does nothing. */
function linkOf(value: string) {
  const text = value.trim()
  if (!text) return null
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`)
    return url.protocol === "https:" || url.protocol === "http:" ? url : null
  } catch {
    return null
  }
}
const hostOf = (value: string) => linkOf(value)?.hostname.replace(/^www\./, "") ?? value

const matches = (item: VaultItem | null, query: string) => {
  if (!query) return true
  if (!item) return false
  const text = [item.title, item.type === "login" ? [item.username, ...item.urls] : [], item.type === "card" ? item.holder : ""]
    .flat()
    .join("\n")
    .toLowerCase()
  return query.split(/\s+/).every((word) => text.includes(word))
}

export function ItemList({
  entries,
  selected,
  bin,
  onSelect,
}: {
  entries: Entry[]
  selected: string | null
  bin: boolean
  onSelect: (id: string) => void
}) {
  const { t, language } = useI18n()
  const [query, setQuery] = useState("")
  const words = query.trim().toLowerCase()
  const shown = entries
    .filter((entry) => matches(entry.item, words))
    .sort((a, b) => (a.item?.title ?? "").localeCompare(b.item?.title ?? "", language, { sensitivity: "base" }))
  return (
    <div className="vault-list">
      <div className="vault-search">
        <HugeiconsIcon icon={Search01Icon} strokeWidth={2} aria-hidden="true" />
        <input
          type="search"
          value={query}
          placeholder={t.list.search}
          aria-label={t.list.search}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      {shown.length === 0 ? (
        <div className="vault-list-empty">
          <p>{words ? t.list.noResults : bin ? t.list.binEmpty : t.list.empty}</p>
          {!words && <span>{bin ? t.list.binBody : t.list.emptyBody}</span>}
        </div>
      ) : (
        <ul className="vault-rows scroll-fade">
          {shown.map((entry) => (
            <li key={entry.id}>
              <button
                type="button"
                className={cn("vault-row", entry.id === selected && "is-selected")}
                aria-current={entry.id === selected ? "true" : undefined}
                onClick={() => onSelect(entry.id)}
              >
                <span className="vault-avatar" aria-hidden="true">
                  {entry.item?.type === "login" && entry.item.title ? (
                    entry.item.title.trim().charAt(0).toUpperCase()
                  ) : (
                    <HugeiconsIcon icon={TYPE_ICONS[entry.item?.type ?? "note"]} strokeWidth={2} />
                  )}
                </span>
                <span className="vault-row-text">
                  <span className="vault-row-title">{entry.item ? entry.item.title || t.list.untitled : t.list.unreadable}</span>
                  {entry.item && subtitle(entry.item) && <span className="vault-row-sub">{subtitle(entry.item)}</span>}
                </span>
                {entry.item?.favorite && <HugeiconsIcon icon={StarIcon} strokeWidth={2} className="vault-row-star" aria-hidden="true" />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function useCopy() {
  const { t } = useI18n()
  return (what: string, value: string) =>
    copySecret(value).then(
      () => toast.success(t.item.copied(what)),
      () => toast.error(t.item.copyFailed)
    )
}

/** One line of an item: its name, its value (dots when secret), and what can be done with it. */
function Line({
  label,
  value,
  secret,
  mono,
  children,
}: {
  label: string
  value: string
  secret?: boolean
  mono?: boolean
  children?: ReactNode
}) {
  const { t } = useI18n()
  const copy = useCopy()
  const [shown, setShown] = useState(false)
  if (!value) return null
  return (
    <div className="vault-line">
      <span className="vault-line-label">{label}</span>
      <span className={cn("vault-line-value", (mono || secret) && "font-mono")} translate="no">
        {secret && !shown ? "••••••••••••" : value}
      </span>
      <span className="vault-line-actions">
        {children}
        {secret && (
          <Button variant="ghost" size="icon-sm" aria-label={shown ? t.item.hide : t.item.show} aria-pressed={shown} onClick={() => setShown(!shown)}>
            <HugeiconsIcon icon={shown ? ViewOffIcon : ViewIcon} strokeWidth={2} aria-hidden="true" />
          </Button>
        )}
        <Button variant="ghost" size="icon-sm" aria-label={`${t.item.copy}: ${label}`} onClick={() => copy(label, value)}>
          <HugeiconsIcon icon={Copy01Icon} strokeWidth={2} aria-hidden="true" />
        </Button>
      </span>
    </div>
  )
}

/** The two-factor code of right now, counting down to the next. */
function TotpLine({ secret }: { secret: string }) {
  const { t } = useI18n()
  const copy = useCopy()
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const config = parseTotp(secret)
  if (!config) return null
  const { code, secondsLeft } = totpCode(config, now)
  const half = Math.ceil(code.length / 2)
  return (
    <div className="vault-line">
      <span className="vault-line-label">{t.item.totp}</span>
      <span className="vault-line-value vault-totp font-mono" translate="no">
        {code.slice(0, half)} {code.slice(half)}
      </span>
      <span className="vault-line-actions">
        <span className={cn("vault-totp-left", secondsLeft <= 5 && "is-ending")} aria-hidden="true">
          {secondsLeft}
        </span>
        <Button variant="ghost" size="icon-sm" aria-label={`${t.item.copy}: ${t.item.totp}`} onClick={() => copy(t.item.totp, code)}>
          <HugeiconsIcon icon={Copy01Icon} strokeWidth={2} aria-hidden="true" />
        </Button>
      </span>
    </div>
  )
}

export function ItemDetail({ entry, onEdit, onGone }: { entry: Entry; onEdit: () => void; onGone: () => void }) {
  const { t, language } = useI18n()
  const [busy, setBusy] = useState(false)
  const item = entry.item
  const inBin = entry.deletedAt !== null

  const run = async (action: () => Promise<unknown>, done: string, gone = false) => {
    setBusy(true)
    try {
      await action()
      toast.success(done)
      if (gone) onGone()
    } catch (failure) {
      toast.error(failure instanceof ConflictError ? t.item.conflict : errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  const changed = new Date(entry.updatedAt).toLocaleDateString(language, { day: "numeric", month: "long", year: "numeric" })

  return (
    <article className="vault-detail">
      <header className="vault-detail-head">
        <span className="vault-avatar is-large" aria-hidden="true">
          {item?.type === "login" && item.title ? (
            item.title.trim().charAt(0).toUpperCase()
          ) : (
            <HugeiconsIcon icon={TYPE_ICONS[item?.type ?? "note"]} strokeWidth={2} />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <h1>{item ? item.title || t.list.untitled : t.list.unreadable}</h1>
          <p>{item ? t.types[item.type] : ""}</p>
        </div>
        <div className="vault-detail-actions">
          {inBin ? (
            <>
              <Button variant="outline" disabled={busy} onClick={() => run(() => restore(entry.id), t.item.restored, true)}>
                <HugeiconsIcon icon={ArrowTurnBackwardIcon} strokeWidth={2} data-icon="inline-start" aria-hidden="true" />
                {t.item.restore}
              </Button>
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button variant="ghost" size="icon" disabled={busy} aria-label={t.item.deleteForever} title={t.item.deleteForever}>
                    <HugeiconsIcon icon={Delete02Icon} strokeWidth={2} aria-hidden="true" />
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>{t.item.deleteTitle}</AlertDialogTitle>
                    <AlertDialogDescription>{t.item.deleteBody}</AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>{t.item.cancel}</AlertDialogCancel>
                    <AlertDialogAction variant="destructive" onClick={() => run(() => remove(entry.id), t.item.deleted, true)}>
                      {t.item.deleteForever}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </>
          ) : (
            <>
              {item && (
                <>
                  <Button
                    variant="ghost"
                    size="icon"
                    disabled={busy}
                    aria-label={item.favorite ? t.item.unfavorite : t.item.favorite}
                    title={item.favorite ? t.item.unfavorite : t.item.favorite}
                    aria-pressed={item.favorite}
                    className={cn(item.favorite && "vault-is-favorite")}
                    onClick={() => run(() => save(entry, { ...item, favorite: !item.favorite }), t.item.saved)}
                  >
                    <HugeiconsIcon icon={StarIcon} strokeWidth={2} aria-hidden="true" />
                  </Button>
                  <Button variant="outline" disabled={busy} onClick={onEdit}>
                    <HugeiconsIcon icon={PencilEdit02Icon} strokeWidth={2} data-icon="inline-start" aria-hidden="true" />
                    {t.item.edit}
                  </Button>
                </>
              )}
              <Button variant="ghost" size="icon" disabled={busy} aria-label={t.item.trash} title={t.item.trash} onClick={() => run(() => trash(entry.id), t.item.trashed, true)}>
                <HugeiconsIcon icon={Delete02Icon} strokeWidth={2} aria-hidden="true" />
              </Button>
            </>
          )}
        </div>
      </header>

      {!item && <p className="vault-detail-note">{t.item.unreadableBody}</p>}

      {item?.type === "login" && (
        <section className="vault-lines">
          <Line label={t.item.username} value={item.username} />
          <Line label={t.item.password} value={item.password} secret />
          <TotpLine secret={item.totp} />
          {item.urls.filter(Boolean).map((url, index) => {
            const link = linkOf(url)
            return (
              <Line key={index} label={t.item.website} value={url}>
                {link && (
                  <Button variant="ghost" size="icon-sm" asChild>
                    <a href={link.href} target="_blank" rel="noopener noreferrer" aria-label={t.item.open} title={t.item.open}>
                      <HugeiconsIcon icon={LinkSquare02Icon} strokeWidth={2} aria-hidden="true" />
                    </a>
                  </Button>
                )}
              </Line>
            )
          })}
        </section>
      )}
      {item?.type === "card" && (
        <section className="vault-lines">
          <Line label={t.item.holder} value={item.holder} />
          <Line label={t.item.number} value={item.number} secret />
          <Line label={t.item.expiry} value={item.expiry} mono />
          <Line label={t.item.code} value={item.code} secret />
          <Line label={t.item.pin} value={item.pin} secret />
        </section>
      )}
      {item?.notes && (
        <section className="vault-notes">
          <h2>{t.item.notes}</h2>
          <p>{item.notes}</p>
        </section>
      )}
      <p className="vault-detail-foot">{t.item.updated(changed)}</p>
    </article>
  )
}

function Field({ label, children, hint }: { label: string; children: (id: string) => ReactNode; hint?: string }) {
  const id = useId()
  return (
    <div className="vault-field">
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {hint && <p className="vault-hint">{hint}</p>}
    </div>
  )
}

const plain = { autoComplete: "off", autoCapitalize: "off", autoCorrect: "off", spellCheck: false, "data-1p-ignore": true, "data-lpignore": "true" } as const

/** Making an item, or changing one. */
export function ItemEditor({
  entry,
  start,
  onDone,
  onCancel,
}: {
  /** The item being changed; null for a new one. */
  entry: Entry | null
  start: VaultItem
  onDone: (saved: Entry) => void
  onCancel: () => void
}) {
  const { t } = useI18n()
  const [item, setItem] = useState(start)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [showPassword, setShowPassword] = useState(entry === null)
  const change = (patch: Partial<VaultItem>) => setItem((current) => ({ ...current, ...patch }) as VaultItem)
  const totpWrong = item.type === "login" && item.totp.trim() !== "" && !parseTotp(item.totp)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    if (!item.title.trim()) return setError(t.item.titleRequired)
    if (totpWrong) return setError(t.item.totpInvalid)
    let next: VaultItem = { ...item, title: item.title.trim() }
    if (next.type === "login") {
      const before = entry?.item?.type === "login" ? entry.item : null
      next = {
        ...next,
        urls: next.urls.map((url) => url.trim()).filter(Boolean),
        totp: next.totp.trim(),
        // The password that was replaced stays with the item, so a mistaken change can be undone.
        history:
          before && before.password && before.password !== next.password
            ? [{ password: before.password, until: new Date().toISOString() }, ...before.history].slice(0, 20)
            : (before?.history ?? []),
      }
    }
    setBusy(true)
    setError("")
    try {
      onDone(await save(entry, next))
      toast.success(t.item.saved)
    } catch (failure) {
      setError(failure instanceof ConflictError ? t.item.conflict : errorText(failure))
      setBusy(false)
    }
  }

  return (
    <form className="vault-detail vault-editor" onSubmit={submit}>
      <header className="vault-detail-head">
        <span className="vault-avatar is-large" aria-hidden="true">
          <HugeiconsIcon icon={TYPE_ICONS[item.type]} strokeWidth={2} />
        </span>
        <div className="min-w-0 flex-1">
          <h1>{t.types[item.type]}</h1>
        </div>
        <div className="vault-detail-actions">
          <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>
            {t.item.cancel}
          </Button>
          <Button type="submit" disabled={busy}>
            {busy && <Spinner />}
            {t.item.save}
          </Button>
        </div>
      </header>
      {error && <p className="vault-error" role="alert">{error}</p>}

      <Field label={t.item.title}>
        {(id) => <Input id={id} value={item.title} autoFocus maxLength={500} {...plain} onChange={(event) => change({ title: event.target.value })} />}
      </Field>

      {item.type === "login" && (
        <>
          <Field label={t.item.username}>
            {(id) => <Input id={id} value={item.username} maxLength={1000} {...plain} onChange={(event) => change({ username: event.target.value })} />}
          </Field>
          <Field label={t.item.password}>
            {(id) => (
              <div className="vault-secret has-two">
                <Input
                  id={id}
                  type={showPassword ? "text" : "password"}
                  value={item.password}
                  maxLength={10000}
                  {...plain}
                  autoComplete="new-password"
                  className={cn(showPassword && "font-mono")}
                  onChange={(event) => change({ password: event.target.value })}
                />
                <Button type="button" variant="ghost" size="icon-sm" aria-label={showPassword ? t.item.hide : t.item.show} aria-pressed={showPassword} onClick={() => setShowPassword(!showPassword)}>
                  <HugeiconsIcon icon={showPassword ? ViewOffIcon : ViewIcon} strokeWidth={2} aria-hidden="true" />
                </Button>
                <GeneratorButton
                  onUse={(password) => {
                    change({ password })
                    setShowPassword(true)
                  }}
                />
              </div>
            )}
          </Field>
          {item.urls.map((url, index) => (
            <Field key={index} label={t.item.website}>
              {(id) => (
                <div className="vault-secret">
                  <Input
                    id={id}
                    value={url}
                    inputMode="url"
                    maxLength={2000}
                    placeholder="example.com"
                    {...plain}
                    onChange={(event) => change({ urls: item.urls.map((other, at) => (at === index ? event.target.value : other)) })}
                  />
                  {item.urls.length > 1 && (
                    <Button type="button" variant="ghost" size="icon-sm" aria-label={t.item.remove} onClick={() => change({ urls: item.urls.filter((_, at) => at !== index) })}>
                      <HugeiconsIcon icon={Cancel01Icon} strokeWidth={2} aria-hidden="true" />
                    </Button>
                  )}
                </div>
              )}
            </Field>
          ))}
          {item.urls.length < 10 && (
            <button type="button" className="vault-link is-start" onClick={() => change({ urls: [...item.urls, ""] })}>
              <HugeiconsIcon icon={Add01Icon} strokeWidth={2} aria-hidden="true" />
              {t.item.addWebsite}
            </button>
          )}
          <Field label={t.item.totpSecret} hint={totpWrong ? undefined : t.item.totpHint}>
            {(id) => (
              <>
                <Input id={id} value={item.totp} maxLength={2000} aria-invalid={totpWrong || undefined} className="font-mono" {...plain} onChange={(event) => change({ totp: event.target.value })} />
                {totpWrong && <p className="vault-error">{t.item.totpInvalid}</p>}
              </>
            )}
          </Field>
        </>
      )}

      {item.type === "card" && (
        <>
          <Field label={t.item.holder}>
            {(id) => <Input id={id} value={item.holder} maxLength={500} {...plain} onChange={(event) => change({ holder: event.target.value })} />}
          </Field>
          <Field label={t.item.number}>
            {(id) => <Input id={id} value={item.number} inputMode="numeric" maxLength={100} className="font-mono" {...plain} onChange={(event) => change({ number: event.target.value })} />}
          </Field>
          <div className="vault-field-row">
            <Field label={t.item.expiry}>
              {(id) => <Input id={id} value={item.expiry} placeholder="MM/YY" maxLength={20} className="font-mono" {...plain} onChange={(event) => change({ expiry: event.target.value })} />}
            </Field>
            <Field label={t.item.code}>
              {(id) => <Input id={id} value={item.code} inputMode="numeric" maxLength={20} className="font-mono" {...plain} onChange={(event) => change({ code: event.target.value })} />}
            </Field>
            <Field label={t.item.pin}>
              {(id) => <Input id={id} value={item.pin} inputMode="numeric" maxLength={20} className="font-mono" {...plain} onChange={(event) => change({ pin: event.target.value })} />}
            </Field>
          </div>
        </>
      )}

      <Field label={t.item.notes}>
        {(id) => <Textarea id={id} value={item.notes} rows={item.type === "note" ? 12 : 4} maxLength={100000} {...plain} onChange={(event) => change({ notes: event.target.value })} />}
      </Field>
    </form>
  )
}
