import { useEffect, useState } from "react"
import { LinkSquare02Icon, SquareLock02Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { Button } from "@even/ui/components/button"
import { Toaster } from "@even/ui/components/sonner"
import { Spinner } from "@even/ui/components/spinner"
import { ThemeProvider } from "@even/ui/lib/theme"
import { toBase64 } from "@even/vault-core/bytes"
import { fieldText, type VaultItem } from "@even/vault-core/items"
import { providerName } from "@even/vault-core/providers"
import { deriveFromShare, openShare, parseShareSecret } from "@even/vault-core/share"
import type { OpenedShare } from "@even/vault-core/wire"
import { KeyLines, Line, linkOf, TotpLine } from "@/components/lines"
import { TYPE_ICONS } from "@/components/sidebar"
import { I18nProvider, useI18n } from "@/i18n"
import { API_URL } from "@/lib/api"
import "./vault.css"

/**
 * The page of a share link (packages/vault-core/src/share.ts): a login, note or card someone
 * shared from Even inloggen, for a person without a vault or an account.
 *
 * The secret is the part of the address after the #, which the browser sends nowhere. It
 * is taken out of the address as this file loads, so it doesn't stay in the address bar
 * or in what the person copies from it. Nothing here is kept: closing the page drops it.
 */
const id = window.location.pathname.split("/").filter(Boolean)[1] ?? ""
const secret = parseShareSecret(window.location.hash.slice(1))
if (window.location.hash) window.history.replaceState(null, "", window.location.pathname)

type State =
  | { step: "closed"; busy?: boolean; error?: string }
  | { step: "open"; item: VaultItem; once: boolean; expiresAt: string }
  | { step: "gone" }
  | { step: "broken" }

function Notice({ title, body }: { title: string; body: string }) {
  return (
    <>
      <h1>{title}</h1>
      <p className="vault-gate-body">{body}</p>
    </>
  )
}

function WebsiteLine({ label, url }: { label: string; url: string }) {
  const { t } = useI18n()
  const link = linkOf(url)
  return (
    <Line label={label} value={url}>
      {link && (
        <Button variant="ghost" size="icon-sm" asChild>
          <a href={link.href} target="_blank" rel="noopener noreferrer" aria-label={t.item.open} title={t.item.open}>
            <HugeiconsIcon icon={LinkSquare02Icon} strokeWidth={2} aria-hidden="true" />
          </a>
        </Button>
      )}
    </Line>
  )
}

function SharedItem() {
  const { t, language } = useI18n()
  const [state, setState] = useState<State>(secret ? { step: "closed" } : { step: "broken" })

  useEffect(() => {
    document.title = "Even inloggen"
    // The same link pasted into this tab only changes what is after the #: start again with it.
    const again = () => window.location.reload()
    window.addEventListener("hashchange", again)
    return () => window.removeEventListener("hashchange", again)
  }, [])

  const show = async () => {
    if (!secret) return
    setState({ step: "closed", busy: true })
    const keys = deriveFromShare(secret)
    let response: Response
    try {
      // Nobody in particular: no cookies, also not of someone who is signed in to Even.
      response = await fetch(`${API_URL}/api/share/${encodeURIComponent(id)}/open`, {
        method: "POST",
        cache: "no-store",
        credentials: "omit",
        headers: { "Content-Type": "application/json", "Accept-Language": language },
        body: JSON.stringify({ authKey: toBase64(keys.authKey) }),
      })
    } catch {
      return setState({ step: "closed", error: t.share.failed })
    }
    if (response.status === 404 || response.status === 400) return setState({ step: "gone" })
    const answer = (await response.json().catch(() => null)) as (Partial<OpenedShare> & { error?: string }) | null
    if (!response.ok || !answer?.data) return setState({ step: "closed", error: answer?.error ?? t.share.failed })
    try {
      setState({ step: "open", item: openShare(keys.key, id, answer.data), once: answer.once === true, expiresAt: answer.expiresAt ?? "" })
    } catch {
      setState({ step: "broken" })
    }
  }

  if (state.step === "open") {
    const { item } = state
    const until = new Date(state.expiresAt).toLocaleString(language, { dateStyle: "long", timeStyle: "short" })
    return (
      <article className="vault-share">
        <header className="vault-detail-head">
          <span className="vault-avatar is-large" aria-hidden="true">
            {(item.type === "login" && item.title.trim().charAt(0).toUpperCase()) || <HugeiconsIcon icon={TYPE_ICONS[item.type]} strokeWidth={2} />}
          </span>
          <div className="min-w-0 flex-1">
            <h1>{item.title || t.list.untitled}</h1>
            <p>{t.share.shared}</p>
          </div>
        </header>
        <section className="vault-lines empty:hidden">
          {item.type === "login" && (
            <>
              <Line label={t.item.username} value={item.username} />
              <Line label={t.item.password} value={item.password} secret />
              <TotpLine secret={item.totp} />
              {item.signIns.map(({ provider, account }, index) => (
                <Line key={`sign-in-${index}`} label={account ? t.item.signInWith(providerName(provider)) : t.item.signInThrough} value={account || providerName(provider)} />
              ))}
              {item.urls.filter(Boolean).map((url, index) => (
                <WebsiteLine key={index} label={t.item.website} url={url} />
              ))}
            </>
          )}
          {item.type === "card" && (
            <>
              <Line label={t.item.holder} value={item.holder} />
              <Line label={t.item.number} value={item.number} secret />
              <Line label={t.item.expiry} value={item.expiry} mono />
              <Line label={t.item.code} value={item.code} secret />
              <Line label={t.item.pin} value={item.pin} secret />
            </>
          )}
          {(item.type === "password" || item.type === "api" || item.type === "database") && <KeyLines item={item} />}
          {item.fields.map((field, index) =>
            field.kind === "url" && !field.hidden ? (
              <WebsiteLine key={`field-${index}`} label={field.label} url={field.value} />
            ) : (
              <Line key={`field-${index}`} label={field.label} value={fieldText(field)} secret={field.hidden} />
            )
          )}
        </section>
        {item.notes && (
          <section className="vault-notes">
            <h2>{t.item.notes}</h2>
            <p>{item.notes}</p>
          </section>
        )}
        <p className="vault-detail-foot">{state.once ? t.share.once : t.share.until(until)}</p>
      </article>
    )
  }

  return (
    <div className="vault-gate-card">
      <span className="vault-gate-mark" aria-hidden="true">
        <HugeiconsIcon icon={SquareLock02Icon} strokeWidth={2} />
      </span>
      {state.step === "gone" && <Notice title={t.share.goneTitle} body={t.share.goneBody} />}
      {state.step === "broken" && <Notice title={t.share.brokenTitle} body={t.share.brokenBody} />}
      {state.step === "closed" && (
        <>
          <Notice title={t.share.title} body={t.share.body} />
          <div className="vault-form">
            {state.error && (
              <p className="vault-error" role="alert">
                {state.error}
              </p>
            )}
            <Button disabled={state.busy} onClick={() => void show()}>
              {state.busy && <Spinner />}
              {state.busy ? t.share.opening : t.share.open}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}

export function SharePage() {
  return (
    <ThemeProvider>
      <I18nProvider>
        <main className="vault-share-page">
          <SharedItem />
        </main>
        <Toaster position="bottom-right" closeButton />
      </I18nProvider>
    </ThemeProvider>
  )
}
