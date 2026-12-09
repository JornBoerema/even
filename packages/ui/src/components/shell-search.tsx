import { createContext, useContext, useEffect, useRef, type ReactNode } from "react"

/**
 * A place in the app in front that the shell's search offers to go to, before
 * anything is typed and while what is typed matches it: a folder, a list, a note.
 */
export type SearchCommand = {
  id: string
  label: string
  /** More words it is found by. */
  keywords?: string[]
  icon?: ReactNode
  /** The group it shows under; the app's name when left out. */
  group?: string
  /** What is open now. */
  current?: boolean
  run: () => void
}

type Registry = Map<string, { current: SearchCommand[] }>

type ShellSearch = {
  /** "Search", in the shell's language. */
  label: string
  open: () => void
  commands: Registry
}

const ShellSearchContext = createContext<ShellSearch | null>(null)

/** Set by the Even shell: one search over every app, opened with ⌘K or the field atop each sidebar. */
export const ShellSearchProvider = ShellSearchContext.Provider

export const useShellSearch = () => useContext(ShellSearchContext)

/**
 * The places this app offers in the shell's search while it is in front. Read
 * when the search opens, so they may change with every render.
 */
export function useSearchCommands(app: string, commands: SearchCommand[]) {
  const registry = useShellSearch()?.commands
  const latest = useRef(commands)
  latest.current = commands
  useEffect(() => {
    if (!registry) return
    const entry = latest
    registry.set(app, entry)
    // A hidden app (React's Activity) drops its effects: then it offers nothing.
    return () => {
      if (registry.get(app) === entry) registry.delete(app)
    }
  }, [registry, app])
}
