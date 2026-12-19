import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react"
import {
  Add01Icon,
  ArrowLeft01Icon,
  Copy01Icon,
  ApiIcon,
  CreditCardIcon,
  Database01Icon,
  LockPasswordIcon,
  Key01Icon,
  LinkSquare02Icon,
  Login03Icon,
  MagicWand01Icon,
  Note01Icon,
  QrCodeIcon,
  Search01Icon,
  Settings01Icon,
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
import { dayText, fieldText, type VaultItem } from "@even/vault-core/items"
import { providerName } from "@even/vault-core/providers"
import { hostOf, matchLogin, safeToFill } from "@even/vault-core/match"
import { parseTotp, totpAbout, totpCode } from "@even/vault-core/totp"
import type { FillAnswer, Message } from "@/background"
import { scanTab } from "@/lib/qr"
import { add, change, lock, refresh, SaveError, showApp, status, touch, type Closed, type Entry, type VaultStatus } from "@/lib/vault"
import { useI18n } from "./i18n"

const send = (message: Message) => chrome.runtime.sendMessage(message)

type Page = { tabId: number; url: string; host: string; title: string } | null

/** The tab in front. Known because you opened the popup on it; no other tab is looked at. */
async function activePage(): Promise<Page> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  const host = tab?.url ? hostOf(tab.url) : null
  return tab?.id !== undefined && tab.url && host ? { tabId: tab.id, url: tab.url, host, title: tab.title ?? host } : null
}

type State = { view: "loading" } | { view: "closed"; why: Closed } | { view: "open"; entries: Entry[]; email: string }

/** While the vault is closed here: how often the app is asked whether it opened. */
const ASK_AGAIN = 2_000

const ask = () => status().catch((): VaultStatus => ({ status: "unreachable" }))
const shown = (vault: VaultStatus): State =>
  vault.status === "open" ? { view: "open", entries: vault.entries, email: vault.owner.email } : { view: "closed", why: vault.status }

export function App() {
  const [state, setState] = useState<State>({ view: "loading" })
  const [page, setPage] = useState<Page>(null)

  const load = useCallback(async () => {
    const vault = await ask()
    setState(shown(vault))
    if (vault.status !== "open") return
    // Shown as the app has it at once; another device's changes follow.
    const fresh = await refresh().catch(() => null)
    setState(fresh ? { view: "open", entries: fresh, email: vault.owner.email } : shown(await ask()))
  }, [])

  useEffect(() => {
    void activePage().then(setPage)
    void load()
  }, [load])

  // Unlocked in the app, or the app started: the vault opens here by itself.
  const closed = state.view === "closed"
  useEffect(() => {
    if (!closed) return
    const timer = setInterval(() => void load(), ASK_AGAIN)
    return () => clearInterval(timer)
  }, [closed, load])

  if (state.view === "loading")
    return (
      <Centered>
        <Spinner />
      </Centered>
    )
  if (state.view === "closed") return <ClosedGate why={state.why} onAgain={load} />
  return (
    <Vault
      entries={state.entries}
      email={state.email}
      page={page}
      onEntries={(entries) => setState({ view: "open", entries, email: state.email })}
      onLock={() => void lock().then(() => setState({ view: "closed", why: "locked" }))}
    />
  )
}

function Centered({ children }: { children: ReactNode }) {
  return <div className="ext-center">{children}</div>
}

/** The app's name as it stands in the app's sidebar. */
function Brand() {
  return (
    <span className="ext-brand">
      <img src="/icons/128.png" alt="" />
      <span translate="no">
        Even inloggen<i aria-hidden="true">.</i>
      </span>
    </span>
  )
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

/**
 * The vault is not open here. It never opens here: the Even inloggen app on this
 * computer holds it, and this shows what that app has open.
 */
function ClosedGate({ why, onAgain }: { why: Closed; onAgain: () => Promise<void> }) {
  const { t } = useI18n()
  const [busy, setBusy] = useState(false)
  const text = t.closed[why]
  // No app to bring to the front: all there is to do is look again.
  const go = async () => {
    setBusy(true)
    if (why !== "missing") await showApp().catch(() => {})
    await onAgain()
    setBusy(false)
  }
  return (
    <Gate title={text.title} body={text.body}>
      <Button size="lg" disabled={busy} onClick={() => void go()}>
        {busy && <Spinner />}
        {text.button}
      </Button>
    </Gate>
  )
}

const TYPE_ICONS: Record<VaultItem["type"], IconSvgElement> = { login: Login03Icon, note: Note01Icon, card: CreditCardIcon, password: LockPasswordIcon, api: ApiIcon, database: Database01Icon }
/** The colours the app gives the kinds without letters. */
const TYPE_TILES = { note: "violet", card: "green", password: "pink", api: "teal", database: "grey" } as const

function subtitle(item: VaultItem) {
  if (item.type === "login") return item.username || item.signIns[0]?.account || hostOf(item.urls[0] ?? "") || ""
  if (item.type === "card") return item.number ? `•••• ${item.number.replace(/\s/g, "").slice(-4)}` : item.holder
  if (item.type === "password") return hostOf(item.url) ?? ""
  if (item.type === "api") return item.username || (hostOf(item.url) ?? "")
  if (item.type === "database") return [item.database, item.server].filter(Boolean).join(" · ")
  return ""
}

/** The provider to sign in with when there is no password to fill in. */
const throughOf = (item: VaultItem | null) => (item?.type === "login" && !item.password ? item.signIns[0]?.provider : undefined)

const searchable = (item: VaultItem) =>
  [item.title, item.type === "login" ? [item.username, ...item.urls, ...item.signIns.flatMap(({ provider, account }) => [providerName(provider), account])] : [], item.type === "card" ? item.holder : "", item.type === "password" ? item.url : "", item.type === "api" ? [item.username, item.url] : [], item.type === "database" ? [item.engine, item.server, item.database, item.username] : [], item.fields.flatMap((field) => [field.label, field.hidden ? "" : field.value])]
    .flat()
    .join("\n")
    .toLowerCase()

/** The app's tile colours, in its order (apps/vault-desktop/src/theme.rs, TILES). */
const TILES = ["orange", "yellow", "green", "teal", "blue", "violet", "pink", "grey"] as const

/** The colour the app gives a login by its title (`tile_for` there): the same item looks the same in both. */
function tileFor(title: string) {
  let hash = 0x811c9dc5
  for (const byte of new TextEncoder().encode(title.trim().toLowerCase())) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0
  hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d) >>> 0
  return TILES[((hash ^ (hash >>> 12)) >>> 0) % TILES.length]!
}

/** The two letters that stand for a title, as in the app: "GitHub" is "Gi". */
function initials(title: string) {
  const [first, second] = Array.from(title).filter((char) => /[\p{L}\p{N}]/u.test(char))
  return first ? first.toUpperCase() + (second ?? "").toLowerCase() : null
}

function Vault({
  entries,
  email,
  page,
  onEntries,
  onLock,
}: {
  entries: Entry[]
  email: string
  page: Page
  onEntries: (entries: Entry[]) => void
  onLock: () => void
}) {
  const { t, language } = useI18n()
  const [query, setQuery] = useState("")
  const [openId, setOpenId] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [settings, setSettings] = useState(false)
  /** Adding a two-factor code: to this login, or to one still to be chosen. */
  const [twoFactor, setTwoFactor] = useState<{ id: string | null } | null>(null)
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
    const provider = throughOf(entry.item)
    const answer = (await send({ type: "fill", itemId: entry.id, tabId: page.tabId, submit: false, provider }).catch(() => undefined)) as FillAnswer | undefined
    if (!answer) return setNotice(t.item.cantReach)
    if (!answer.ok)
      return setNotice(answer.reason === "other-site" ? t.item.moved : answer.reason === "not-secure" ? t.item.notSecure : t.item.cantReach)
    const result = answer.result
    if ("refused" in result) return setNotice(result.refused === "moved" ? t.item.moved : t.item.cantReach)
    if (provider && !result.pressed) return setNotice(t.item.pickProvider(providerName(provider)))
    if (!provider && !result.username && !result.password && !result.code) return setNotice(t.item.noFields)
    if (answer.codeCopied) {
      setNotice(t.item.codeCopied)
      return void setTimeout(() => window.close(), 1400)
    }
    window.close()
  }

  if (settings) return <Settings email={email} onBack={() => setSettings(false)} />
  if (twoFactor) {
    const logins = twoFactor.id ? entries.filter((entry) => entry.id === twoFactor.id) : here
    return (
      <TwoFactor
        logins={logins}
        onBack={() => setTwoFactor(null)}
        onSaved={(next, id) => {
          onEntries(next)
          setTwoFactor(null)
          setOpenId(id)
          const saved = next.find((entry) => entry.id === id)
          setNotice(saved && fitOf(saved) ? t.twoFactor.saved : t.twoFactor.savedElsewhere)
        }}
      />
    )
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
        onTwoFactor={() => {
          setNotice("")
          setTwoFactor({ id: current.id })
        }}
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
          {throughOf(entry.item) ? t.item.signIn : t.item.fill}
        </Button>
      )}
    </li>
  )

  return (
    <div className="ext-vault">
      <header className="ext-head">
        <Brand />
        <IconButton label={t.list.openApp} icon={LinkSquare02Icon} onClick={() => void showApp().then(() => window.close())} />
        <IconButton label={t.settings.title} icon={Settings01Icon} onClick={() => setSettings(true)} />
        <IconButton label={t.list.lock} icon={SquareLock02Icon} onClick={onLock} />
      </header>
      <div className="ext-bar is-search">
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
      </div>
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
              {here.length > 0 && (
                <button type="button" className="ext-add" onClick={() => setTwoFactor({ id: null })}>
                  <span aria-hidden="true">
                    <HugeiconsIcon icon={QrCodeIcon} strokeWidth={2} />
                  </span>
                  {t.twoFactor.scan}
                </button>
              )}
            </div>
          </section>
        )}
        {words.length > 0 && found.length === 0 && entries.length > 0 && <p className="ext-empty is-center">{t.list.noResults}</p>}
        {(words.length ? found : rest).length > 0 && (
          <section>
            {!words.length && <h2>{t.list.all}</h2>}
            <ul>{(words.length ? [...here, ...rest] : rest).map(row)}</ul>
          </section>
        )}
        {entries.length === 0 && (
          <div className="ext-blank">
            <span aria-hidden="true">
              <HugeiconsIcon icon={Key01Icon} strokeWidth={1.8} />
            </span>
            <strong>{t.list.empty}</strong>
            <p>{page ? t.list.emptyHere : t.list.emptyBody}</p>
          </div>
        )}
      </div>
    </div>
  )
}

/** What is set once and then left alone: kept out of the list's way. */
function Settings({ email, onBack }: { email: string; onBack: () => void }) {
  const { t } = useI18n()
  return (
    <div className="ext-vault">
      <header className="ext-bar">
        <IconButton label={t.item.back} icon={ArrowLeft01Icon} onClick={onBack} />
        <span className="ext-detail-title">{t.settings.title}</span>
      </header>
      <div className="ext-scroll">
        <div className="ext-lines">
          <Standard />
          <div className="ext-line">
            <span className="ext-line-text">
              <span className="ext-line-label">{t.settings.account}</span>
              <span className="ext-line-value">{email}</span>
            </span>
          </div>
        </div>
      </div>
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
    <div className="ext-line ext-standard">
      <div>
        <span id={id}>{t.settings.standard}</span>
        <small>{state.fixed ? t.settings.standardFixed : t.settings.standardBody}</small>
      </div>
      <Switch aria-labelledby={id} checked={state.on} disabled={state.fixed} onCheckedChange={(next) => void change(next).then(read, read)} />
    </div>
  )
}

function Avatar({ item }: { item: VaultItem | null }) {
  const letters = item?.type === "login" ? initials(item.title) : null
  const tile = !item ? "none" : item.type === "login" ? tileFor(item.title) : TYPE_TILES[item.type]
  return (
    <span className="ext-avatar" data-tile={tile} aria-hidden="true">
      {letters ?? <HugeiconsIcon icon={item ? TYPE_ICONS[item.type] : SquareLock02Icon} strokeWidth={2} />}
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

/** Without `onCopied` it is only shown. */
function Line({ label, value, secret, onCopied }: { label: string; value: string; secret?: boolean; onCopied?: (what: string) => void }) {
  const { t } = useI18n()
  const [shown, setShown] = useState(false)
  if (!value) return null
  return (
    <div className="ext-line">
      <span className="ext-line-text">
        <span className="ext-line-label">{label}</span>
        <span className={cn("ext-line-value", secret && "font-mono")} translate="no">
          {secret && !shown ? "••••••••••" : value}
        </span>
      </span>
      {secret && (
        <Button variant="ghost" size="icon-sm" aria-label={shown ? t.item.hide : t.item.show} aria-pressed={shown} onClick={() => setShown(!shown)}>
          <HugeiconsIcon icon={shown ? ViewOffIcon : ViewIcon} strokeWidth={2} aria-hidden="true" />
        </Button>
      )}
      {onCopied && (
        <Button variant="ghost" size="icon-sm" aria-label={`${t.item.copy}: ${label}`} onClick={() => void copy(value).then(() => onCopied(label))}>
          <HugeiconsIcon icon={Copy01Icon} strokeWidth={2} aria-hidden="true" />
        </Button>
      )}
    </div>
  )
}

/** The code as it is now. Without `onCopied` it is only shown. */
function TotpLine({ secret, onCopied }: { secret: string; onCopied?: (what: string) => void }) {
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
      <span className="ext-line-text">
        <span className="ext-line-label">{t.item.totp}</span>
        <span className="ext-line-value is-code font-mono" translate="no">
          {code.slice(0, half)} {code.slice(half)}
        </span>
      </span>
      <span className={cn("ext-totp-left", secondsLeft <= 5 && "is-ending")} aria-hidden="true">
        {secondsLeft}
      </span>
      {onCopied && (
        <Button variant="ghost" size="icon-sm" aria-label={`${t.item.copy}: ${t.item.totp}`} onClick={() => void copy(code).then(() => onCopied(t.item.totp))}>
          <HugeiconsIcon icon={Copy01Icon} strokeWidth={2} aria-hidden="true" />
        </Button>
      )}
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
  onTwoFactor,
}: {
  entry: Entry
  canFill: boolean
  notice: string
  onBack: () => void
  onFill: () => void
  onNotice: (notice: string) => void
  onTwoFactor: () => void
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
            {throughOf(item) ? t.item.signIn : t.item.fill}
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
              {item.signIns.map(({ provider, account }, index) => (
                <Line
                  key={`sign-in-${index}`}
                  label={account ? t.item.signInWith(providerName(provider)) : t.item.signInThrough}
                  value={account || providerName(provider)}
                  onCopied={account ? copied : undefined}
                />
              ))}
              {item.passkeys.map((passkey) => (
                <Line key={passkey.credentialId} label={t.item.passkey(passkey.rpId)} value={passkey.userName || passkey.userDisplayName || passkey.rpId} />
              ))}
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
          {item?.type === "password" && (
            <>
              <Line label={t.item.password} value={item.password} secret onCopied={copied} />
              <Line label={t.item.website} value={item.url} onCopied={copied} />
            </>
          )}
          {item?.type === "api" && (
            <>
              <Line label={t.item.usernameOrId} value={item.username} onCopied={copied} />
              <Line label={t.item.key} value={item.key} secret onCopied={copied} />
              <Line label={t.item.address} value={item.url} onCopied={copied} />
              <Line label={t.item.expires} value={dayText(item.expires)} onCopied={copied} />
            </>
          )}
          {item?.type === "database" && (
            <>
              <Line label={t.item.engine} value={item.engine} onCopied={copied} />
              <Line label={t.item.server} value={item.server} onCopied={copied} />
              <Line label={t.item.port} value={item.port} onCopied={copied} />
              <Line label={t.item.database} value={item.database} onCopied={copied} />
              <Line label={t.item.username} value={item.username} onCopied={copied} />
              <Line label={t.item.password} value={item.password} secret onCopied={copied} />
              <Line label={t.item.options} value={item.options} onCopied={copied} />
            </>
          )}
          {item?.fields.map((field, index) => (
            <Line key={`field-${index}`} label={field.label} value={fieldText(field)} secret={field.hidden} onCopied={copied} />
          ))}
        </div>
        {item?.type === "login" && (
          <button type="button" className="ext-add is-quiet" onClick={onTwoFactor}>
            <HugeiconsIcon icon={QrCodeIcon} strokeWidth={2} aria-hidden="true" />
            {item.totp ? t.twoFactor.replace : t.twoFactor.add}
          </button>
        )}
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

/**
 * Keeps the two-factor secret a site shows with a login: read from the QR code on
 * the page, or pasted. Shows the code it gives before anything is saved.
 */
function TwoFactor({ logins, onBack, onSaved }: { logins: Entry[]; onBack: () => void; onSaved: (entries: Entry[], id: string) => void }) {
  const { t } = useI18n()
  const [secret, setSecret] = useState("")
  const [scanning, setScanning] = useState(false)
  const [problem, setProblem] = useState("")
  // With one login there is nothing to choose; with more, one without a code is the likely one.
  const [chosen, setChosen] = useState(() => (logins.find(({ item }) => item?.type === "login" && !item.totp) ?? logins[0])?.id ?? "")
  const [busy, setBusy] = useState(false)
  const name = useId()
  const valid = parseTotp(secret) !== null
  const { issuer, account } = totpAbout(secret)
  const target = logins.find((entry) => entry.id === chosen)?.item
  const replaces = target?.type === "login" && target.totp !== "" && target.totp !== secret.trim()

  const take = (text: string) => {
    setSecret(text)
    setProblem(!text.trim() || parseTotp(text) ? "" : /^otpauth-migration:/i.test(text.trim()) ? t.twoFactor.export : t.twoFactor.wrong)
  }
  const scan = useCallback(async () => {
    setScanning(true)
    setProblem("")
    const found = await scanTab()
    setScanning(false)
    if (found.ok) take(found.text)
    else setProblem(t.twoFactor.problems[found.reason])
  }, [])
  useEffect(() => void scan(), [scan])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || !valid || !chosen) return
    setBusy(true)
    setProblem("")
    try {
      // On top of the newest version, so a change made elsewhere isn't lost.
      const item = (await refresh())?.find((entry) => entry.id === chosen)?.item
      if (item?.type !== "login") throw new SaveError("locked")
      onSaved(await change(chosen, { ...item, totp: secret.trim() }), chosen)
    } catch (failure) {
      setProblem(failure instanceof SaveError ? t.add.errors[failure.reason] : t.add.failed)
      setBusy(false)
    }
  }

  return (
    <form className="ext-vault" onSubmit={submit}>
      <header className="ext-bar">
        <IconButton label={t.item.back} icon={ArrowLeft01Icon} onClick={onBack} />
        <span className="ext-detail-title">{t.twoFactor.title}</span>
        <Button type="submit" size="sm" className="ext-fill" disabled={busy || !valid || !chosen}>
          {busy && <Spinner />}
          {t.add.save}
        </Button>
      </header>
      <div className="ext-scroll ext-form">
        {problem && <p className="ext-error" role="alert">{problem}</p>}
        {valid ? (
          <div className="ext-lines">
            {(issuer || account) && (
              <div className="ext-line">
                <span className="ext-line-text">
                  <span className="ext-line-label">{issuer || t.twoFactor.account}</span>
                  <span className="ext-line-value" translate="no">
                    {account || issuer}
                  </span>
                </span>
              </div>
            )}
            <TotpLine secret={secret} />
          </div>
        ) : (
          <>
            {!problem && <p className="ext-hint">{scanning ? t.twoFactor.looking : t.twoFactor.body}</p>}
            <Button type="button" variant="outline" disabled={scanning} onClick={() => void scan()}>
              {scanning ? <Spinner /> : <HugeiconsIcon icon={QrCodeIcon} strokeWidth={2} aria-hidden="true" />}
              {t.twoFactor.again}
            </Button>
            <label>
              <span>{t.twoFactor.paste}</span>
              <Input
                value={secret}
                maxLength={2000}
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                className="font-mono"
                onChange={(event) => take(event.target.value)}
              />
            </label>
          </>
        )}
        {valid && logins.length > 1 && (
          <fieldset className="ext-choose">
            <legend>{t.twoFactor.choose}</legend>
            {logins.map((entry) => (
              <label key={entry.id}>
                <input type="radio" name={name} checked={entry.id === chosen} onChange={() => setChosen(entry.id)} />
                <Avatar item={entry.item} />
                <span className="ext-row-text">
                  <span className="ext-row-title">{entry.item?.title || t.list.untitled}</span>
                  {entry.item && subtitle(entry.item) && <span className="ext-row-sub">{subtitle(entry.item)}</span>}
                </span>
              </label>
            ))}
          </fieldset>
        )}
        {valid && logins.length === 1 && <p className="ext-hint">{t.twoFactor.savedWith(target?.title || t.list.untitled)}</p>}
        {valid && replaces && <p className="ext-error">{t.twoFactor.replaces}</p>}
      </div>
    </form>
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
          passkeys: [],
          signIns: [],
          notes: "",
          fields: [],
          favorite: false,
          group: "",
          history: [],
        })
      )
    } catch (failure) {
      setError(failure instanceof SaveError ? t.add.errors[failure.reason] : t.add.failed)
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
