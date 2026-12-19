import { useEffect, useState, type ReactNode } from "react"
import { Copy01Icon, ViewIcon, ViewOffIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { toast } from "sonner"
import { Button } from "@even/ui/components/button"
import { cn } from "@even/ui/lib/utils"
import { dayText, type VaultItem } from "@even/vault-core/items"
import { parseTotp, totpCode } from "@even/vault-core/totp"
import { useI18n } from "@/i18n"
import { copySecret } from "@/lib/clipboard"

// The lines of an opened item: in the vault (items.tsx) and on the page of a share link (share.tsx).

/** A web address to open, or null: only http(s), so a stored "javascript:" does nothing. */
export function linkOf(value: string) {
  const text = value.trim()
  if (!text) return null
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`)
    return url.protocol === "https:" || url.protocol === "http:" ? url : null
  } catch {
    return null
  }
}
export const hostOf = (value: string) => linkOf(value)?.hostname.replace(/^www\./, "") ?? value

function useCopy() {
  const { t } = useI18n()
  return (what: string, value: string) =>
    copySecret(value).then(
      () => toast.success(t.item.copied(what)),
      () => toast.error(t.item.copyFailed)
    )
}

/** One line of an item: its name, its value (dots when secret), and what can be done with it. */
export function Line({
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
export function TotpLine({ secret }: { secret: string }) {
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

/** What is in a password, an API's credentials or a database. */
export function KeyLines({ item }: { item: Extract<VaultItem, { type: "password" | "api" | "database" }> }) {
  const { t } = useI18n()
  if (item.type === "password")
    return (
      <>
        <Line label={t.item.password} value={item.password} secret />
        <Line label={t.item.website} value={item.url} />
      </>
    )
  if (item.type === "api")
    return (
      <>
        <Line label={t.item.usernameOrId} value={item.username} />
        <Line label={t.item.key} value={item.key} secret />
        <Line label={t.item.address} value={item.url} />
        <Line label={t.item.expires} value={dayText(item.expires)} />
      </>
    )
  return (
    <>
      <Line label={t.item.engine} value={item.engine} />
      <Line label={t.item.server} value={item.server} />
      <Line label={t.item.port} value={item.port} />
      <Line label={t.item.database} value={item.database} />
      <Line label={t.item.username} value={item.username} />
      <Line label={t.item.password} value={item.password} secret />
      <Line label={t.item.options} value={item.options} />
    </>
  )
}
