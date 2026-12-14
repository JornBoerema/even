import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react"
import {
  Add01Icon,
  ArrowLeft01Icon,
  Copy01Icon,
  CreditCardIcon,
  LinkSquare02Icon,
  Login03Icon,
  Logout03Icon,
  MagicWand01Icon,
  Note01Icon,
  Search01Icon,
  SquareLock02Icon,
  ViewIcon,
  ViewOffIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react"
import { Button } from "@even/ui/components/button"
import { Input } from "@even/ui/components/input"
import { Spinner } from "@even/ui/components/spinner"
import { Switch } from "@even/ui/components/switch"
import { cn } from "@even/ui/lib/utils"
import { generatePassword } from "@even/vault-core/generator"
import type { VaultItem } from "@even/vault-core/items"
import { hostOf, matchLogin, safeToFill } from "@even/vault-core/match"
import { parseTotp, totpCode } from "@even/vault-core/totp"
import type { FillAnswer, Message } from "@/background"
import { APP_URL } from "@/lib/config"
import { api, clearSession, readSession, type Account } from "@/lib/session"
import { add, lock, refresh, status, touch, unlock, WrongPasswordError, type Entry } from "@/lib/vault"
import { useI18n } from "./i18n"

const send = (message: Message) => chrome.runtime.sendMessage(message)
const openTab = (url: string) => void chrome.tabs.create({ url }).then(() => window.close())

type Page = { tabId: number; url: string; host: string; title: string } | null

/** The tab in front. Known because you opened the popup on it; no other tab is looked at. */
async function activePage(): Promise<Page> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  const host = tab?.url ? hostOf(tab.url) : null
  return tab?.id !== undefined && tab.url && host ? { tabId: tab.id, url: tab.url, host, title: tab.title ?? host } : null
}

type State =
  | { view: "loading" }
  | { view: "failed" }
  | { view: "signed-out" }
  | { view: "none" }
  | { view: "locked" }
  | { view: "open"; entries: Entry[] }

export function App() {
  const { t } = useI18n()
  const [state, setState] = useState<State>({ view: "loading" })
  const [account, setAccount] = useState<Account | null>(null)
  const [page, setPage] = useState<Page>(null)

  const load = useCallback(async () => {
    setState({ view: "loading" })
    try {
      const session = await readSession()
      setAccount(session?.account ?? null)
      if (!session) return setState({ view: "signed-out" })
      const vault = await status()
      if (vault.status !== "open") return setState({ view: vault.status })
      setState({ view: "open", entries: vault.entries })
      // Shown from memory at once; another device's changes follow.
      const fresh = await refresh()
      setState(fresh ? { view: "open", entries: fresh } : { view: "locked" })
    } catch {
      setState((await readSession()) ? { view: "failed" } : { view: "signed-out" })
    }
  }, [])

  useEffect(() => {
    void activePage().then(setPage)
    void load()
  }, [load])

  if (state.view === "loading")
    return (
      <Centered>
        <Spinner />
      </Centered>
    )
  if (state.view === "failed")
    return (
      <Centered>
        <p>{t.failed}</p>
        <Button variant="outline" onClick={() => void load()}>
          {t.retry}
        </Button>
      </Centered>
    )
  if (state.view === "signed-out") return <SignedOut onDone={load} />
  if (state.view === "none")
    return (
      <Gate title={t.none.title} body={t.none.body}>
        <Button size="lg" onClick={() => openTab(`${APP_URL}/passwords`)}>
          {t.none.button}
        </Button>
      </Gate>
    )
  if (state.view === "locked")
    return <Locked email={account?.email ?? ""} onOpen={(entries) => setState({ view: "open", entries })} />
  return (
    <Vault
      entries={state.entries}
      email={account?.email ?? ""}
      page={page}
      onEntries={(entries) => setState({ view: "open", entries })}
      onLock={() => void lock(true).then(() => setState({ view: "locked" }))}
      onSignOut={async () => {
        await api("/api/auth/sign-out", { method: "POST", body: {} }).catch(() => {})
        await clearSession()
        setState({ view: "signed-out" })
      }}
    />
  )
}

function Centered({ children }: { children: ReactNode }) {
  return <div className="ext-center">{children}</div>
}

function Gate({ title, body, children }: { title: string; body?: string; children: ReactNode }) {
  return (
    <div className="ext-gate">
      <img className="ext-mark" src="/icons/128.png" alt="" />
      <h1>{title}</h1>
      {body && <p>{body}</p>}
      {children}
    </div>
  )
}

function SignedOut({ onDone }: { onDone: () => void }) {
  const { t } = useI18n()
  const [waiting, setWaiting] = useState(false)
  const [error, setError] = useState("")
  const start = async () => {
    setWaiting(true)
    setError("")
    // The sign-in window may close this popup; the background finishes the job either way.
    const answer = (await send({ type: "sign-in" }).catch(() => null)) as { ok: boolean } | null
    if (answer?.ok) return onDone()
    setWaiting(false)
    setError(t.signIn.failed)
  }
  return (
    <Gate title={t.signIn.title} body={waiting ? t.signIn.waiting : t.signIn.body}>
      {error && <p className="ext-error" role="alert">{error}</p>}
      <Button size="lg" disabled={waiting} onClick={() => void start()}>
        {waiting && <Spinner />}
        {t.signIn.button}
      </Button>
    </Gate>
  )
}

function Locked({ email, onOpen }: { email: string; onOpen: (entries: Entry[]) => void }) {
  const { t } = useI18n()
  const [password, setPassword] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const id = useId()
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || !password) return
    setBusy(true)
    setError("")
    try {
      onOpen(await unlock(password))
    } catch (failure) {
      setError(failure instanceof WrongPasswordError ? t.locked.wrong : failure instanceof Error ? failure.message : t.failed)
      setPassword("")
      setBusy(false)
    }
  }
  return (
    <Gate title={t.locked.title} body={email}>
      <form className="ext-form" onSubmit={submit}>
        <label htmlFor={id} className="sr-only">
          {t.locked.password}
        </label>
        <Input
          key={error}
          id={id}
          type="password"
          value={password}
          placeholder={t.locked.password}
          autoFocus
          autoComplete="off"
          aria-invalid={!!error || undefined}
          className="h-10 text-center"
          onChange={(event) => setPassword(event.target.value)}
        />
        {error && <p className="ext-error" role="alert">{error}</p>}
        <Button type="submit" size="lg" disabled={busy || !password}>
          {busy && <Spinner />}
          {busy ? t.locked.unlocking : t.locked.unlock}
        </Button>
      </form>
    </Gate>
  )
}

const TYPE_ICONS: Record<VaultItem["type"], IconSvgElement> = { login: Login03Icon, note: Note01Icon, card: CreditCardIcon }

function subtitle(item: VaultItem) {
  if (item.type === "login") return item.username || hostOf(item.urls[0] ?? "") || ""
  if (item.type === "card") return item.number ? `•••• ${item.number.replace(/\s/g, "").slice(-4)}` : item.holder
  return ""
}

const searchable = (item: VaultItem) =>
  [item.title, item.type === "login" ? [item.username, ...item.urls] : [], item.type === "card" ? item.holder : ""]
    .flat()
    .join("\n")
    .toLowerCase()

/** A colour of its own per item, always the same one. */
const hueOf = (text: string) => Array.from(text).reduce((sum, char) => (sum * 31 + char.codePointAt(0)!) % 360, 7)

function Vault({
  entries,
  email,
  page,
  onEntries,
  onLock,
  onSignOut,
}: {
  entries: Entry[]
  email: string
  page: Page
  onEntries: (entries: Entry[]) => void
  onLock: () => void
  onSignOut: () => void
}) {
  const { t, language } = useI18n()
  const [query, setQuery] = useState("")
  const [openId, setOpenId] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [notice, setNotice] = useState("")

  // Any use of the popup counts as using the vault.
  useEffect(() => {
    const use = () => void touch()
    use()
    window.addEventListener("pointerdown", use)
    window.addEventListener("keydown", use)
    return () => {
      window.removeEventListener("pointerdown", use)
      window.removeEventListener("keydown", use)
    }
  }, [])

  const fitOf = (entry: Entry) => (page && entry.item?.type === "login" ? matchLogin(entry.item.urls, page.url) : null)
  const byTitle = (a: Entry, b: Entry) => (a.item?.title ?? "").localeCompare(b.item?.title ?? "", language, { sensitivity: "base" })
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const found = entries.filter((entry) => words.every((word) => (entry.item ? searchable(entry.item).includes(word) : false))).sort(byTitle)
  // The exact site first, then a login saved for the site it is part of.
  const here = found.filter((entry) => fitOf(entry)).sort((a, b) => Number(fitOf(b) === "exact") - Number(fitOf(a) === "exact"))
  const rest = found.filter((entry) => !fitOf(entry))
  const current = entries.find((entry) => entry.id === openId) ?? null

  const fill = async (entry: Entry) => {
    if (!page || entry.item?.type !== "login") return
    if (!fitOf(entry)) return setNotice(t.item.otherSite)
    if (!safeToFill(page.url)) return setNotice(t.item.notSecure)
    // The background decides once more, on what the browser says the page is.
    const answer = (await send({ type: "fill", itemId: entry.id, tabId: page.tabId, submit: false }).catch(() => undefined)) as FillAnswer | undefined
    if (!answer) return setNotice(t.item.cantReach)
    if (!answer.ok)
      return setNotice(answer.reason === "other-site" ? t.item.moved : answer.reason === "not-secure" ? t.item.notSecure : t.item.cantReach)
    const result = answer.result
    if ("refused" in result) return setNotice(result.refused === "moved" ? t.item.moved : t.item.cantReach)
    if (!result.username && !result.password) return setNotice(t.item.noFields)
    if (answer.codeCopied) {
      setNotice(t.item.codeCopied)
      return void setTimeout(() => window.close(), 1400)
    }
    window.close()
  }

  if (adding && page)
    return (
      <AddLogin
        page={page}
        onCancel={() => setAdding(false)}
        onSaved={(next) => {
          onEntries(next)
          setAdding(false)
        }}
      />
    )
  if (current)
    return (
      <Detail
        entry={current}
        canFill={Boolean(page && fitOf(current))}
        notice={notice}
        onBack={() => {
          setOpenId(null)
          setNotice("")
        }}
        onFill={() => void fill(current)}
        onNotice={setNotice}
      />
    )

  const row = (entry: Entry) => (
    <li key={entry.id} className="ext-row">
      <button type="button" className="ext-row-open" onClick={() => setOpenId(entry.id)}>
        <Avatar item={entry.item} />
        <span className="ext-row-text">
          <span className="ext-row-title">{entry.item ? entry.item.title || t.list.untitled : t.list.unreadable}</span>
          {entry.item && subtitle(entry.item) && <span className="ext-row-sub">{subtitle(entry.item)}</span>}
        </span>
      </button>
      {fitOf(entry) && (
        <Button size="sm" className="ext-row-fill ext-fill" onClick={() => void fill(entry)}>
          {t.item.fill}
        </Button>
      )}
    </li>
  )

  return (
    <div className="ext-vault">
      <header className="ext-bar">
        <div className="ext-search">
          <HugeiconsIcon icon={Search01Icon} strokeWidth={2} aria-hidden="true" />
          <input
            type="search"
            value={query}
            autoFocus
            placeholder={t.list.search}
            aria-label={t.list.search}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      </header>
      {notice && <p className="ext-notice" role="status">{notice}</p>}
      <div className="ext-scroll">
        {page && !words.length && (
          <section>
            <h2>{t.list.thisSite(page.host.replace(/^www\./, ""))}</h2>
            <div className="ext-site">
              {here.length > 0 && <ul>{here.map(row)}</ul>}
              <button type="button" className="ext-add" onClick={() => setAdding(true)}>
                <span aria-hidden="true">
                  <HugeiconsIcon icon={Add01Icon} strokeWidth={2} />
                </span>
                {here.length ? t.list.add : t.list.addFirst}
              </button>
            </div>
          </section>
        )}
        {words.length > 0 && found.length === 0 && <p className="ext-empty is-center">{t.list.noResults}</p>}
        {(words.length ? found : rest).length > 0 && (
          <section>
            {!words.length && <h2>{t.list.all}</h2>}
            <ul>{(words.length ? [...here, ...rest] : rest).map(row)}</ul>
          </section>
        )}
        {entries.length === 0 && !page && <p className="ext-empty is-center">{t.list.empty}</p>}
      </div>
      <Standard />
      <footer className="ext-foot">
        <span className="ext-foot-who" title={email}>
          {email}
        </span>
        <IconButton label={t.list.openEven} icon={LinkSquare02Icon} onClick={() => openTab(`${APP_URL}/passwords`)} />
        <IconButton label={t.list.lock} icon={SquareLock02Icon} onClick={onLock} />
        <IconButton label={t.list.signOut} icon={Logout03Icon} onClick={onSignOut} />
      </footer>
    </div>
  )
}

/**
 * Even as the browser's password manager: the browser's own stops offering to save
 * passwords, and stops dropping its list of addresses under a sign-in field (it
 * takes the e-mail field for one), so only Even shows there. Switching it off
 * gives the browser's own settings back.
 */
function Standard() {
  const { t } = useI18n()
  const id = useId()
  const [state, setState] = useState<{ on: boolean; fixed: boolean } | null>(null)
  const read = useCallback(async () => {
    const { passwordSavingEnabled, autofillAddressEnabled } = chrome.privacy.services
    const [saving, addresses] = await Promise.all([passwordSavingEnabled.get({}), autofillAddressEnabled.get({})])
    // Saving passwords is the heart of it; an address list someone else decides about doesn't undo that.
    const on = saving.levelOfControl === "controlled_by_this_extension" && saving.value === false
    setState({ on, fixed: saving.levelOfControl === "not_controllable" || saving.levelOfControl === "controlled_by_other_extensions" })
    // Switched on before the address list was part of it: bring that along.
    if (on && addresses.levelOfControl === "controllable_by_this_extension") await autofillAddressEnabled.set({ value: false })
  }, [])
  useEffect(() => void read().catch(() => {}), [read])
  if (!state) return null
  const change = async (next: boolean) => {
    const { passwordSavingEnabled, autofillAddressEnabled } = chrome.privacy.services
    for (const setting of [passwordSavingEnabled, autofillAddressEnabled])
      await (next ? setting.set({ value: false }) : setting.clear({})).catch(() => {})
  }
  return (
    <div className="ext-standard">
      <div>
        <span id={id}>{t.list.standard}</span>
        <small>{state.fixed ? t.list.standardFixed : t.list.standardBody}</small>
      </div>
      <Switch aria-labelledby={id} checked={state.on} disabled={state.fixed} onCheckedChange={(next) => void change(next).then(read, read)} />
    </div>
  )
}

function Avatar({ item }: { item: VaultItem | null }) {
  return (
    <span className="ext-avatar" aria-hidden="true" style={{ "--hue": hueOf(item?.title ?? "") } as CSSProperties}>
      {item?.type === "login" && item.title ? item.title.trim().charAt(0).toUpperCase() : <HugeiconsIcon icon={TYPE_ICONS[item?.type ?? "note"]} strokeWidth={2} />}
    </span>
  )
}

function IconButton({ label, icon, onClick }: { label: string; icon: IconSvgElement; onClick: () => void }) {
  return (
    <Button variant="ghost" size="icon-sm" aria-label={label} title={label} onClick={onClick}>
      <HugeiconsIcon icon={icon} strokeWidth={2} aria-hidden="true" />
    </Button>
  )
}

/** Copies a secret; the background takes it off the clipboard again half a minute later. */
async function copy(text: string) {
  await navigator.clipboard.writeText(text)
  void send({ type: "clipboard-copied" }).catch(() => {})
}

function Line({ label, value, secret, onCopied }: { label: string; value: string; secret?: boolean; onCopied: (what: string) => void }) {
  const { t } = useI18n()
  const [shown, setShown] = useState(false)
  if (!value) return null
  return (
    <div className="ext-line">
      <span className="ext-line-label">{label}</span>
      <span className={cn("ext-line-value", secret && "font-mono")} translate="no">
        {secret && !shown ? "••••••••••" : value}
      </span>
      {secret && (
        <Button variant="ghost" size="icon-sm" aria-label={shown ? t.item.hide : t.item.show} aria-pressed={shown} onClick={() => setShown(!shown)}>
          <HugeiconsIcon icon={shown ? ViewOffIcon : ViewIcon} strokeWidth={2} aria-hidden="true" />
        </Button>
      )}
      <Button variant="ghost" size="icon-sm" aria-label={`${t.item.copy}: ${label}`} onClick={() => void copy(value).then(() => onCopied(label))}>
        <HugeiconsIcon icon={Copy01Icon} strokeWidth={2} aria-hidden="true" />
      </Button>
    </div>
  )
}

function TotpLine({ secret, onCopied }: { secret: string; onCopied: (what: string) => void }) {
  const { t } = useI18n()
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
    <div className="ext-line">
      <span className="ext-line-label">{t.item.totp}</span>
      <span className="ext-line-value font-mono" translate="no">
        {code.slice(0, half)} {code.slice(half)}
      </span>
      <span className={cn("ext-totp-left", secondsLeft <= 5 && "is-ending")} aria-hidden="true">
        {secondsLeft}
      </span>
      <Button variant="ghost" size="icon-sm" aria-label={`${t.item.copy}: ${t.item.totp}`} onClick={() => void copy(code).then(() => onCopied(t.item.totp))}>
        <HugeiconsIcon icon={Copy01Icon} strokeWidth={2} aria-hidden="true" />
      </Button>
    </div>
  )
}

function Detail({
  entry,
  canFill,
  notice,
  onBack,
  onFill,
  onNotice,
}: {
  entry: Entry
  canFill: boolean
  notice: string
  onBack: () => void
  onFill: () => void
  onNotice: (notice: string) => void
}) {
  const { t } = useI18n()
  const item = entry.item
  const copied = (what: string) => onNotice(t.item.copied(what))
  return (
    <div className="ext-vault">
      <header className="ext-bar">
        <IconButton label={t.item.back} icon={ArrowLeft01Icon} onClick={onBack} />
        <Avatar item={item} />
        <span className="ext-detail-title">{item ? item.title || t.list.untitled : t.list.unreadable}</span>
        {item?.type === "login" && canFill && (
          <Button size="sm" className="ext-fill" onClick={onFill}>
            {t.item.fill}
          </Button>
        )}
      </header>
      {notice && <p className="ext-notice" role="status">{notice}</p>}
      <div className="ext-scroll">
        {item?.type === "login" && !canFill && <p className="ext-hint">{t.item.otherSite}</p>}
        <div className="ext-lines">
          {item?.type === "login" && (
            <>
              <Line label={t.item.username} value={item.username} onCopied={copied} />
              <Line label={t.item.password} value={item.password} secret onCopied={copied} />
              <TotpLine secret={item.totp} onCopied={copied} />
              {item.urls.filter(Boolean).map((url, index) => (
                <Line key={index} label={t.item.website} value={url} onCopied={copied} />
              ))}
            </>
          )}
          {item?.type === "card" && (
            <>
              <Line label={t.item.holder} value={item.holder} onCopied={copied} />
              <Line label={t.item.number} value={item.number} secret onCopied={copied} />
              <Line label={t.item.expiry} value={item.expiry} onCopied={copied} />
              <Line label={t.item.code} value={item.code} secret onCopied={copied} />
              <Line label={t.item.pin} value={item.pin} secret onCopied={copied} />
            </>
          )}
        </div>
        {item?.notes && (
          <div className="ext-notes">
            <h2>{t.item.notes}</h2>
            <p>{item.notes}</p>
          </div>
        )}
      </div>
    </div>
  )
}

function AddLogin({ page, onCancel, onSaved }: { page: NonNullable<Page>; onCancel: () => void; onSaved: (entries: Entry[]) => void }) {
  const { t } = useI18n()
  const site = page.host.replace(/^www\./, "")
  const [title, setTitle] = useState(site)
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [shown, setShown] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const first = useRef<HTMLInputElement>(null)
  useEffect(() => first.current?.focus(), [])
  const plain = { autoComplete: "off", autoCapitalize: "off", autoCorrect: "off", spellCheck: false } as const

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || !title.trim()) return
    setBusy(true)
    setError("")
    try {
      onSaved(
        await add({
          type: "login",
          title: title.trim(),
          username,
          password,
          urls: [site],
          totp: "",
          notes: "",
          fields: [],
          favorite: false,
          history: [],
        })
      )
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t.add.failed)
      setBusy(false)
    }
  }

  return (
    <form className="ext-vault" onSubmit={submit}>
      <header className="ext-bar">
        <IconButton label={t.add.cancel} icon={ArrowLeft01Icon} onClick={onCancel} />
        <span className="ext-detail-title">{t.add.title}</span>
        <Button type="submit" size="sm" className="ext-fill" disabled={busy || !title.trim()}>
          {busy && <Spinner />}
          {t.add.save}
        </Button>
      </header>
      <div className="ext-scroll ext-form">
        {error && <p className="ext-error" role="alert">{error}</p>}
        <label>
          <span>{t.add.name}</span>
          <Input value={title} maxLength={500} {...plain} onChange={(event) => setTitle(event.target.value)} />
        </label>
        <label>
          <span>{t.add.username}</span>
          <Input ref={first} value={username} maxLength={1000} {...plain} onChange={(event) => setUsername(event.target.value)} />
        </label>
        <label>
          <span>{t.add.password}</span>
          <span className="ext-password">
            <Input
              type={shown ? "text" : "password"}
              value={password}
              maxLength={10000}
              {...plain}
              autoComplete="new-password"
              className={cn(shown && "font-mono")}
              onChange={(event) => setPassword(event.target.value)}
            />
            <Button type="button" variant="ghost" size="icon-sm" aria-label={shown ? t.item.hide : t.item.show} aria-pressed={shown} onClick={() => setShown(!shown)}>
              <HugeiconsIcon icon={shown ? ViewOffIcon : ViewIcon} strokeWidth={2} aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t.add.generate}
              title={t.add.generate}
              onClick={() => {
                setPassword(generatePassword())
                setShown(true)
              }}
            >
              <HugeiconsIcon icon={MagicWand01Icon} strokeWidth={2} aria-hidden="true" />
            </Button>
          </span>
        </label>
        <label>
          <span>{t.add.website}</span>
          <Input value={site} readOnly tabIndex={-1} className="text-muted-foreground" />
        </label>
      </div>
    </form>
  )
}
