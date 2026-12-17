import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { VAULT_ON } from "@even/ui/lib/switches"
import { answerBridge, provideBridge } from "@even/vault-web/embed"

/**
 * An open vault in this app opens the Even browser extension on this computer
 * too, unless switched off in the vault's security settings. The app's Rust side
 * (src-tauri/src/vault_bridge.rs) carries the extension's questions here and the
 * answers back; it can't read them. What is answered is decided in the vault
 * itself. macOS only for now.
 *
 * While Even inloggen is switched off there is no vault in this app to pass on:
 * the app then takes back what an earlier version left in the browsers, so the
 * extension no longer starts it to ask.
 */
export function openExtensionWithVault() {
  if (!navigator.userAgent.includes("Mac")) return
  if (!VAULT_ON) {
    void invoke("vault_bridge_set", { enabled: false }).catch(() => {})
    return
  }
  void listen<{ id: number; request: unknown }>("vault-bridge-request", ({ payload }) => {
    void answerBridge(payload.request)
      .catch(() => ({ open: false, reason: "unreachable" }))
      .then((answer) => invoke("vault_bridge_reply", { id: payload.id, answer }))
  })
  provideBridge((enabled) => void invoke("vault_bridge_set", { enabled }).catch(() => {}))
}
