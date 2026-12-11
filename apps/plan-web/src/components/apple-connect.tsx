import { useState, type FormEvent } from "react"
import { toast } from "sonner"
import { Button } from "@even/ui/components/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@even/ui/components/dialog"
import { Input } from "@even/ui/components/input"
import { Label } from "@even/ui/components/label"
import { Spinner } from "@even/ui/components/spinner"
import { useI18n } from "@/i18n"
import { errorText } from "@/lib/api"
import { useIcloudAccounts } from "@/lib/calendar"

const APPLE_ACCOUNT = "https://account.apple.com/account/manage"

/**
 * Connects an iCloud account for its calendars. Apple has no sign-in page for
 * other apps, so the address and an app-specific password are asked for here.
 * With `email` it asks a connected account for a new password.
 */
export function AppleConnectDialog({ email: known, onClose }: { email?: string; onClose: () => void }) {
  const { t: all } = useI18n()
  const t = all.apple
  const { connect } = useIcloudAccounts()
  const [email, setEmail] = useState(known ?? "")
  const [password, setPassword] = useState("")
  const ready = email.trim().includes("@") && password.trim().length >= 8

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!ready || connect.isPending) return
    connect.mutate(
      { email: email.trim(), password: password.trim() },
      {
        onSuccess: () => {
          toast.success(all.connect.connected)
          onClose()
        },
      }
    )
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t.title}</DialogTitle>
            <DialogDescription>{t.body}</DialogDescription>
          </DialogHeader>
          <a className="w-fit text-sm font-medium text-primary underline-offset-4 hover:underline" href={APPLE_ACCOUNT} target="_blank" rel="noreferrer">
            {t.makePassword}
          </a>
          <div className="grid gap-1.5">
            <Label htmlFor="apple-email">{t.email}</Label>
            <Input
              id="apple-email"
              type="email"
              autoComplete="off"
              placeholder={t.emailPlaceholder}
              value={email}
              readOnly={Boolean(known)}
              autoFocus={!known}
              onChange={(event) => setEmail(event.target.value)}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="apple-password">{t.password}</Label>
            <Input
              id="apple-password"
              type="password"
              autoComplete="off"
              placeholder="xxxx-xxxx-xxxx-xxxx"
              value={password}
              autoFocus={Boolean(known)}
              aria-describedby="apple-password-hint"
              aria-invalid={connect.isError || undefined}
              onChange={(event) => setPassword(event.target.value)}
            />
            <p id="apple-password-hint" className="text-xs text-muted-foreground">
              {t.passwordHint}
            </p>
          </div>
          {connect.isError && (
            <p role="alert" className="text-sm text-destructive">
              {errorText(connect.error)}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t.cancel}
            </Button>
            <Button type="submit" disabled={!ready || connect.isPending}>
              {connect.isPending && <Spinner />}
              {t.submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
