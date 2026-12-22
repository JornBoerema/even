// The app is type-checked in apps/todo-web, where its "@/" imports resolve.
// The shell only needs what it mounts.
import type { EvenAuthClient } from "@even/auth/client"

export declare function TodoEmbed(): React.JSX.Element
/** The user's one workspace around every app: its id is what their data hangs on. */
export declare function TodoOrganizations(props: { children: React.ReactNode }): React.JSX.Element
export declare function TodoSettingsNav(): React.JSX.Element
/** A shared list, on its own under `base`. */
export declare function TodoPublic(props: { base: string }): React.JSX.Element
export declare const authClient: EvenAuthClient
