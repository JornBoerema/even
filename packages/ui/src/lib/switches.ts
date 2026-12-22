/**
 * Even inloggen (the vault) is switched off in the Even app since 2026-12-17: it
 * is to come back as an app of its own. Nothing is removed: the code, the API
 * (`/api/vault`) and everyone's vault stay as they are, and the browser extension
 * keeps working for who has it. `true` puts it back in the app row, with its
 * shortcut, and lets the desktop app open the extension again.
 */
export const VAULT_ON: boolean = false

/**
 * Even doen (tasks) and Even noteren (notes) are switched off in the Even app since
 * 2026-12-22. Nothing is removed: the code, the API and everyone's lists and notes
 * stay as they are, and shared links keep working. Off, an app has no place in the
 * row, the rail, the search, the shortcuts or the settings, mails can't become
 * tasks and reminders don't ring. The API (`apps/api/src/lib/switches.ts`: Evi, and
 * reminders to the phone) and the iPhone app (`apps/mail-ios/EvenMail/Core/Switches.swift`)
 * have the same switches: keep them in step.
 */
export const TODO_ON: boolean = false
export const NOTES_ON: boolean = false

/** The apps still to come (Even bewaren, Even chatten), shown greyed out. Off since 2026-12-22. */
export const UPCOMING_ON: boolean = false

/**
 * The "All apps" button at the sidebar's foot, where each app is pinned to the row or
 * taken out. Off since 2026-12-22: the row then shows every app, whatever was pinned
 * before; those choices stay saved for when it comes back.
 */
export const LAUNCHER_ON: boolean = false
