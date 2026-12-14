import { useId, useState, type FormEvent, type ReactNode } from "react"
import { Copy01Icon, Download04Icon, MagicWand01Icon, PrinterIcon, SquareLock02Icon, ViewIcon, ViewOffIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { toast } from "sonner"
import { Button } from "@even/ui/components/button"
import { Checkbox } from "@even/ui/components/checkbox"
import { Input } from "@even/ui/components/input"
import { Spinner } from "@even/ui/components/spinner"
import { Textarea } from "@even/ui/components/textarea"
import { saveFile } from "@even/ui/lib/downloads"
import { cn } from "@even/ui/lib/utils"
import { useI18n } from "@/i18n"
import { errorText } from "@/lib/api"
import { copySecret } from "@/lib/clipboard"
import { recover, setup, unlock, WrongKeyError } from "@/lib/store"
import { MIN_MASTER_LENGTH, passwordScore } from "@/lib/strength"

/** The page a closed vault shows: one column in the middle. */
function Gate({ title, body, children }: { title: string; body: string; children: ReactNode }) {
  return (
    <div className="vault-gate">
      <div className="vault-gate-card">
        <span className="vault-gate-mark" aria-hidden="true">
          <HugeiconsIcon icon={SquareLock02Icon} strokeWidth={1.8} />
        </span>
        <h1>{title}</h1>
        <p className="vault-gate-body">{body}</p>
        {children}
      </div>
    </div>
  )
}

/** A password field with an eye. Never autofilled by the browser's own password manager as a site login. */
export function SecretInput({
  value,
  onChange,
  label,
  autoFocus,
  autoComplete = "off",
  invalid,
  mono,
  shown: shownProp,
  onShownChange,
}: {
  value: string
  onChange: (value: string) => void
  label: string
  autoFocus?: boolean
  autoComplete?: string
  invalid?: boolean
  mono?: boolean
  /** Whether the value is readable; kept here unless the parent takes it over. */
  shown?: boolean
  onShownChange?: (shown: boolean) => void
}) {
  const { t } = useI18n()
  const [own, setOwn] = useState(false)
  const shown = shownProp ?? own
  const setShown = onShownChange ?? setOwn
  const id = useId()
  return (
    <div className="vault-field">
      <label htmlFor={id}>{label}</label>
      <div className="vault-secret">
        <Input
          id={id}
          type={shown ? "text" : "password"}
          value={value}
          autoFocus={autoFocus}
          autoComplete={autoComplete}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={invalid || undefined}
          className={cn("h-9", mono && shown && "font-mono")}
          onChange={(event) => onChange(event.target.value)}
        />
        <button type="button" className="vault-eye" aria-label={shown ? t.item.hide : t.item.show} aria-pressed={shown} onClick={() => setShown(!shown)}>
          <HugeiconsIcon icon={shown ? ViewOffIcon : ViewIcon} strokeWidth={2} aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}

/** How strong a new master password looks, in four steps. */
export function Strength({ password }: { password: string }) {
  const { t } = useI18n()
  const score = passwordScore(password)
  if (!password) return <p className="vault-hint">{t.setup.hint}</p>
  return (
    <div className="vault-strength" data-score={score}>
      <div className="vault-strength-bar" aria-hidden="true">
        {[1, 2, 3, 4].map((step) => (
          <span key={step} className={cn(step <= score && "is-on")} />
        ))}
      </div>
      <span>{password.length < MIN_MASTER_LENGTH ? t.setup.tooShort : t.setup.strength[score as 0 | 1 | 2 | 3 | 4]}</span>
    </div>
  )
}

/** Two fields for a new master password; answers it once it is long enough and typed twice the same. */
export function NewPasswordFields({
  password,
  repeat,
  onPassword,
  onRepeat,
  labels,
  autoFocus,
}: {
  password: string
  repeat: string
  onPassword: (value: string) => void
  onRepeat: (value: string) => void
  labels: { password: string; repeat: string }
  autoFocus?: boolean
}) {
  const { t } = useI18n()
  const mismatch = repeat.length > 0 && repeat !== password
  const [shown, setShown] = useState(false)
  // The passphrase that was made here, while it is still the one in the field.
  const [made, setMade] = useState("")
  const generated = made !== "" && made === password
  const generate = async () => {
    // The wordlist only loads for whoever asks for a passphrase.
    const { generatePassphrase } = await import("@even/vault-core/passphrase")
    const phrase = generatePassphrase()
    setMade(phrase)
    onPassword(phrase)
    // It is typed again below, never copied there: typing it is the first step to knowing it.
    onRepeat("")
  }
  return (
    <>
      <SecretInput label={labels.password} value={password} onChange={onPassword} autoFocus={autoFocus} autoComplete="new-password" shown={shown} onShownChange={setShown} mono />
      <Strength password={password} />
      {generated && (
        <>
          {/* Shown whole and readable, whatever the field above does: it has to be read to be remembered. */}
          <div className="vault-passphrase" translate="no">
            {made.split("-").map((word, index) => (
              <span key={index}>{word}</span>
            ))}
          </div>
          <p className="vault-hint">{t.setup.generated}</p>
        </>
      )}
      <button type="button" className="vault-link is-start is-generate" onClick={generate}>
        <HugeiconsIcon icon={MagicWand01Icon} strokeWidth={2} aria-hidden="true" />
        {generated ? t.setup.again : t.setup.generate}
      </button>
      <SecretInput label={labels.repeat} value={repeat} onChange={onRepeat} autoComplete="new-password" invalid={mismatch} />
      {mismatch && <p className="vault-error">{t.setup.mismatch}</p>}
    </>
  )
}

export const passwordReady = (password: string, repeat: string) => passwordScore(password) >= 2 && password === repeat

export function Setup({ onRecoveryKey }: { onRecoveryKey: (key: string) => void }) {
  const { t } = useI18n()
  const [password, setPassword] = useState("")
  const [repeat, setRepeat] = useState("")
  const [understood, setUnderstood] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const understandId = useId()

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || !understood || !passwordReady(password, repeat)) return
    setBusy(true)
    setError("")
    try {
      onRecoveryKey(await setup(password))
    } catch (failure) {
      setError(errorText(failure))
      setBusy(false)
    }
  }

  return (
    <Gate title={t.setup.title} body={t.setup.body}>
      <form className="vault-form" onSubmit={submit}>
        <NewPasswordFields
          password={password}
          repeat={repeat}
          onPassword={setPassword}
          onRepeat={setRepeat}
          labels={{ password: t.setup.password, repeat: t.setup.repeat }}
          autoFocus
        />
        <div className="vault-check">
          <Checkbox id={understandId} checked={understood} onCheckedChange={(checked) => setUnderstood(checked === true)} />
          <label htmlFor={understandId}>{t.setup.understand}</label>
        </div>
        {error && <p className="vault-error" role="alert">{error}</p>}
        <Button type="submit" size="lg" disabled={busy || !understood || !passwordReady(password, repeat)}>
          {busy && <Spinner />}
          {busy ? t.setup.creating : t.setup.create}
        </Button>
      </form>
    </Gate>
  )
}

export function Unlock({ onRecoveryKey }: { onRecoveryKey: (key: string) => void }) {
  const { t } = useI18n()
  const [recovering, setRecovering] = useState(false)
  const [password, setPassword] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")

  if (recovering) return <Recover onBack={() => setRecovering(false)} onRecoveryKey={onRecoveryKey} />

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || !password) return
    setBusy(true)
    setError("")
    try {
      await unlock(password)
    } catch (failure) {
      setError(failure instanceof WrongKeyError ? t.unlock.wrong : errorText(failure))
      setPassword("")
      setBusy(false)
    }
  }

  return (
    <Gate title={t.unlock.title} body={t.unlock.body}>
      <form className="vault-form" onSubmit={submit}>
        {/* Keyed on the error so the emptied field takes the cursor again. */}
        <SecretInput key={error} label={t.unlock.password} value={password} onChange={setPassword} autoFocus autoComplete="current-password" invalid={!!error} />
        {error && <p className="vault-error" role="alert">{error}</p>}
        <Button type="submit" size="lg" disabled={busy || !password}>
          {busy && <Spinner />}
          {busy ? t.unlock.unlocking : t.unlock.unlock}
        </Button>
        <button type="button" className="vault-link" onClick={() => setRecovering(true)}>
          {t.unlock.forgot}
        </button>
      </form>
    </Gate>
  )
}

function Recover({ onBack, onRecoveryKey }: { onBack: () => void; onRecoveryKey: (key: string) => void }) {
  const { t } = useI18n()
  const [key, setKey] = useState("")
  const [password, setPassword] = useState("")
  const [repeat, setRepeat] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const keyId = useId()
  const ready = key.replace(/[\s-]/g, "").length === 40 && passwordReady(password, repeat)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || !ready) return
    setBusy(true)
    setError("")
    try {
      onRecoveryKey(await recover(key, password))
    } catch (failure) {
      setError(failure instanceof WrongKeyError ? t.recover.wrong : errorText(failure))
      setBusy(false)
    }
  }

  return (
    <Gate title={t.recover.title} body={t.recover.body}>
      <form className="vault-form" onSubmit={submit}>
        <div className="vault-field">
          <label htmlFor={keyId}>{t.recover.key}</label>
          <Textarea
            id={keyId}
            value={key}
            rows={2}
            autoFocus
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
            className="resize-none font-mono text-[13px] uppercase"
            onChange={(event) => setKey(event.target.value)}
          />
        </div>
        <NewPasswordFields
          password={password}
          repeat={repeat}
          onPassword={setPassword}
          onRepeat={setRepeat}
          labels={{ password: t.recover.newPassword, repeat: t.recover.repeat }}
        />
        {error && <p className="vault-error" role="alert">{error}</p>}
        <Button type="submit" size="lg" disabled={busy || !ready}>
          {busy && <Spinner />}
          {busy ? t.recover.working : t.recover.submit}
        </Button>
        <button type="button" className="vault-link" onClick={onBack}>
          {t.recover.back}
        </button>
      </form>
    </Gate>
  )
}

/** The recovery key on paper: printed from a window of its own, so nothing else is on the page. */
function printKey(text: string) {
  const frame = document.createElement("iframe")
  frame.style.cssText = "position:fixed;width:0;height:0;border:0;visibility:hidden"
  document.body.append(frame)
  const page = frame.contentDocument
  if (!page) return frame.remove()
  const pre = page.createElement("pre")
  pre.style.cssText = "font:14px/1.6 ui-monospace,Menlo,monospace;white-space:pre-wrap;margin:48px"
  pre.textContent = text
  page.body.append(pre)
  frame.contentWindow?.print()
  setTimeout(() => frame.remove(), 60_000)
}

/** Shows a recovery key: once after setting up or recovering, and again from the security page. */
export function RecoveryKeySheet({
  recoveryKey,
  email,
  confirm,
  onDone,
}: {
  recoveryKey: string
  email: string
  /** Asks to tick that it was kept, before going on. */
  confirm: boolean
  onDone: () => void
}) {
  const { t } = useI18n()
  const [kept, setKept] = useState(false)
  const keptId = useId()
  const text = t.recoveryKey.fileText(recoveryKey, email)

  // The desktop app saves it in Downloads and can show it there; a browser shows its own download.
  const download = () =>
    saveFile(t.recoveryKey.fileName, new Blob([text], { type: "text/plain;charset=utf-8" })).then(
      (saved) =>
        toast.success(saved.reveal ? t.recoveryKey.savedInDownloads : t.recoveryKey.downloaded, {
          action: saved.reveal ? { label: t.recoveryKey.showFile, onClick: saved.reveal } : undefined,
        }),
      () => toast.error(t.recoveryKey.downloadFailed)
    )

  return (
    <Gate title={t.recoveryKey.title} body={t.recoveryKey.body}>
      <div className="vault-form">
        <div className="vault-recovery-key" translate="no">
          {recoveryKey.split("-").map((group, index) => (
            <span key={index}>{group}</span>
          ))}
        </div>
        <div className="vault-recovery-actions">
          <Button
            variant="outline"
            onClick={() =>
              copySecret(recoveryKey).then(
                () => toast.success(t.item.copied(t.security.recoveryKey)),
                () => toast.error(t.item.copyFailed)
              )
            }
          >
            <HugeiconsIcon icon={Copy01Icon} strokeWidth={2} data-icon="inline-start" aria-hidden="true" />
            {t.recoveryKey.copy}
          </Button>
          <Button variant="outline" onClick={download}>
            <HugeiconsIcon icon={Download04Icon} strokeWidth={2} data-icon="inline-start" aria-hidden="true" />
            {t.recoveryKey.download}
          </Button>
          <Button variant="outline" onClick={() => printKey(text)}>
            <HugeiconsIcon icon={PrinterIcon} strokeWidth={2} data-icon="inline-start" aria-hidden="true" />
            {t.recoveryKey.print}
          </Button>
        </div>
        {confirm && (
          <div className="vault-check">
            <Checkbox id={keptId} checked={kept} onCheckedChange={(checked) => setKept(checked === true)} />
            <label htmlFor={keptId}>{t.recoveryKey.saved}</label>
          </div>
        )}
        <Button size="lg" disabled={confirm && !kept} onClick={onDone}>
          {confirm ? t.recoveryKey.done : t.recoveryKey.close}
        </Button>
      </div>
    </Gate>
  )
}
