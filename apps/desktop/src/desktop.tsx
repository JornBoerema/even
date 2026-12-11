import { Component, useEffect, useState, type ReactNode } from "react"
import { authClient } from "@even/todo-web/embed"
import { EvenShell } from "@even/shell/shell"
import { hideSplash } from "@even/shell/splash"
import { Button } from "@even/ui/components/button"
import { Toaster } from "@even/ui/components/sonner"
import { ThemeProvider } from "@even/ui/lib/theme"
import { forgetMailOnDisk } from "./mail-storage"
import { SignIn } from "./sign-in"
import { useDesktopApp, useRequiredUpdate, useUpdateRequired } from "./updates"
import { useWindowDragging } from "./window"

const isMac = navigator.userAgent.includes("Mac")

/** The apps, with this computer's version of Even and its updates in the settings. */
function Apps() {
  const desktop = useDesktopApp()
  return <EvenShell desktop={desktop} />
}

/**
 * Instead of the apps when the API no longer answers this version: nothing
 * else works, so the update is all there is to do.
 */
function UpdateRequired() {
  const { ready, install, texts } = useRequiredUpdate()
  const [restarting, setRestarting] = useState(false)
  useEffect(hideSplash, [])
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center" data-tauri-drag-region>
      <p className="font-medium">{texts.title}</p>
      <p className="max-w-sm text-sm text-muted-foreground">{texts.help}</p>
      {ready ? (
        <Button
          className="mt-3"
          disabled={restarting}
          onClick={() => {
            setRestarting(true)
            void install().catch(() => setRestarting(false))
          }}
        >
          {restarting ? texts.restarting : texts.restart}
        </Button>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">{texts.downloading}</p>
      )}
    </div>
  )
}

function Gate() {
  const { data, isPending, error } = authClient.useSession()
  // Only when the API says there is no session; offline, the cache is what shows.
  const signedOut = !isPending && !data && !error
  useEffect(() => {
    if (signedOut) void forgetMailOnDisk()
  }, [signedOut])
  useEffect(() => {
    if (!isPending) hideSplash()
  }, [isPending])
  if (isPending) return <div className="desktop-loading" data-tauri-drag-region />
  if (!data) return <SignIn mac={isMac} />
  return <Apps />
}

/**
 * Without this a crash while the apps start leaves an empty root under the
 * splash, which then never leaves. Now the splash goes and the error shows, so
 * it can be reported (and the devtools, F12 or ⌥⌘I, have the rest).
 */
class Crash extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  componentDidCatch(error: Error) {
    console.error(error)
    hideSplash()
  }
  render() {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center" data-tauri-drag-region>
        <p className="font-medium">Even kon niet starten.</p>
        <pre className="max-w-full overflow-auto rounded-md bg-muted p-3 text-left text-xs whitespace-pre-wrap select-text">
          {`${error.name}: ${error.message}\n${error.stack ?? ""}`}
        </pre>
        <button className="text-sm underline" onClick={() => window.location.reload()}>
          Opnieuw proberen
        </button>
      </div>
    )
  }
}

export function Desktop() {
  useWindowDragging()
  const updateRequired = useUpdateRequired()
  return (
    <ThemeProvider>
      <Crash>{updateRequired ? <UpdateRequired /> : <Gate />}</Crash>
      <Toaster position="bottom-right" closeButton />
    </ThemeProvider>
  )
}
