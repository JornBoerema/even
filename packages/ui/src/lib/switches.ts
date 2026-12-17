/**
 * Even inloggen (the vault) is switched off in the Even app since 2026-12-17: it
 * is to come back as an app of its own. Nothing is removed: the code, the API
 * (`/api/vault`) and everyone's vault stay as they are, and the browser extension
 * keeps working for who has it. `true` puts it back in the app row, with its
 * shortcut, and lets the desktop app open the extension again.
 */
export const VAULT_ON: boolean = false
