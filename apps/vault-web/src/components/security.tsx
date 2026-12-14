import { useState, type FormEvent } from "react"
import { toast } from "sonner"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@even/ui/components/alert-dialog"
import { Button } from "@even/ui/components/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@even/ui/components/select"
import { Spinner } from "@even/ui/components/spinner"
import { Switch } from "@even/ui/components/switch"
import { useI18n } from "@/i18n"
import { errorText } from "@/lib/api"
import {
  AUTO_LOCK_CHOICES,
  autoLockMinutes,
  bridgeAvailable,
  bridgeEnabled,
  setBridgeEnabled,
  changePassword,
  recoveryKey,
  renewRecoveryKey,
  setAutoLockMinutes,
  WrongKeyError,
  type AutoLockMinutes,
} from "@/lib/store"
import { NewPasswordFields, passwordReady, SecretInput } from "./gate"

function ChangePassword() {
  const { t } = useI18n()
  const [current, setCurrent] = useState("")
  const [next, setNext] = useState("")
  const [repeat, setRepeat] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const ready = current.length > 0 && passwordReady(next, repeat)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || !ready) return
    setBusy(true)
    setError("")
    try {
      await changePassword(current, next)
      toast.success(t.security.changed)
      setCurrent("")
      setNext("")
      setRepeat("")
    } catch (failure) {
      setError(failure instanceof WrongKeyError ? t.security.wrong : errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="vault-form" onSubmit={submit}>
      <SecretInput label={t.security.current} value={current} onChange={setCurrent} autoComplete="current-password" />
      <NewPasswordFields password={next} repeat={repeat} onPassword={setNext} onRepeat={setRepeat} labels={{ password: t.security.next, repeat: t.security.repeat }} />
      {error && <p className="vault-error" role="alert">{error}</p>}
      <Button type="submit" className="self-start" disabled={busy || !ready}>
        {busy && <Spinner />}
        {t.security.change}
      </Button>
    </form>
  )
}

/** Asks for the master password, then makes a new recovery key. */
function NewRecoveryKey({ open, onOpenChange, onKey }: { open: boolean; onOpenChange: (open: boolean) => void; onKey: (key: string) => void }) {
  const { t } = useI18n()
  const [password, setPassword] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || !password) return
    setBusy(true)
    setError("")
    try {
      const key = await renewRecoveryKey(password)
      setPassword("")
      onOpenChange(false)
      onKey(key)
    } catch (failure) {
      setError(failure instanceof WrongKeyError ? t.security.wrong : errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <form className="contents" onSubmit={submit}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t.security.newKeyTitle}</AlertDialogTitle>
            <AlertDialogDescription>{t.security.newKeyBody}</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="vault-form">
            <SecretInput label={t.security.current} value={password} onChange={setPassword} autoFocus autoComplete="current-password" invalid={!!error} />
            {error && <p className="vault-error" role="alert">{error}</p>}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel type="button">{t.item.cancel}</AlertDialogCancel>
            <Button type="submit" disabled={busy || !password}>
              {busy && <Spinner />}
              {t.security.newKeyConfirm}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function Security({ onShowKey }: { onShowKey: (key: string, fresh: boolean) => void }) {
  const { t } = useI18n()
  const [minutes, setMinutes] = useState(autoLockMinutes)
  const [renewing, setRenewing] = useState(false)
  const [bridge, setBridge] = useState(bridgeEnabled)
  return (
    <div className="vault-security scroll-fade">
      <h1>{t.security.title}</h1>

      <section className="vault-how">
        <h2>{t.security.how}</h2>
        <ul>
          {Object.values(t.security.howBody).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </section>

      <section className="vault-setting">
        <div>
          <h2>{t.security.autoLock}</h2>
          <p>{t.security.autoLockBody}</p>
        </div>
        <Select
          value={String(minutes)}
          onValueChange={(value) => {
            const next = Number(value) as AutoLockMinutes
            setMinutes(next)
            setAutoLockMinutes(next)
          }}
        >
          <SelectTrigger aria-label={t.security.autoLock}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            {AUTO_LOCK_CHOICES.map((choice) => (
              <SelectItem key={choice} value={String(choice)}>
                {t.security.minutes(choice)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </section>

      {bridgeAvailable() && (
        <section className="vault-setting">
          <div>
            <h2 id="vault-bridge">{t.security.bridge}</h2>
            <p>{t.security.bridgeBody}</p>
          </div>
          <Switch
            aria-labelledby="vault-bridge"
            checked={bridge}
            onCheckedChange={(next) => {
              setBridge(next)
              setBridgeEnabled(next)
            }}
          />
        </section>
      )}

      <section className="vault-setting">
        <div>
          <h2>{t.security.recoveryKey}</h2>
          <p>{t.security.recoveryBody}</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => onShowKey(recoveryKey(), false)}>
            {t.security.showKey}
          </Button>
          <Button variant="outline" onClick={() => setRenewing(true)}>
            {t.security.newKey}
          </Button>
        </div>
      </section>
      <NewRecoveryKey open={renewing} onOpenChange={setRenewing} onKey={(key) => onShowKey(key, true)} />

      <section className="vault-setting is-stacked">
        <div>
          <h2>{t.security.changePassword}</h2>
          <p>{t.security.changeBody}</p>
        </div>
        <ChangePassword />
      </section>
    </div>
  )
}
