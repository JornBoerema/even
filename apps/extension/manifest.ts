/**
 * The extension's manifest, written into the build by vite.config.ts.
 *
 * What it may do is kept as small as the job allows:
 * - no content script and no access to "all sites": a page is only touched when
 *   you press Fill, through activeTab, and only the tab in front;
 * - the only host it may call is the Even API;
 * - its own pages may load nothing from anywhere else (content_security_policy).
 */

/** Pins the id of a build loaded from disk (packages/auth/src/extension.ts). A public key; the store gives its own. */
const DEV_KEY =
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEApcGnGmrTxtJHqwEnzVQD7wKqqblaeqsji4KPuyFZ034cEPOv0VTVochbiMLhi+G3D/2C1VVkzeZ4ZXh208bymi1exiLckiQKbiQzTehkGbURS1y9LIAzEOVnA2BscyH1Q54De5io//xLtwlZ6QML5zWy/X33cQqUCmDY0+TGHZuazJPA0CUAr2Dhd1nAsoi0yDmjsDlRxKVW4/1auSKWaTFC4gtvzRaXnwA2w7UiE5MRNeLeCdHNKG1XlegsgmAp9eUPV3UNUIvN4NClSC50gbdasT9LCh10q/RdMTM6jjdxKYwWKwCiWx6//4xeHYnUnUjqAiI/nir8yhLsZ+8tIwIDAQAB"

export function manifest({ version, apiUrl, store }: { version: string; apiUrl: string; store: boolean }) {
  const api = new URL(apiUrl).origin
  return {
    manifest_version: 3,
    name: "Even",
    description: "Your Even vault beside every site: fill in a login when you ask for it.",
    version,
    ...(store ? {} : { key: DEV_KEY }),
    minimum_chrome_version: "120",
    icons: { 16: "icons/16.png", 32: "icons/32.png", 48: "icons/48.png", 128: "icons/128.png" },
    action: { default_popup: "popup.html", default_title: "Even" },
    background: { service_worker: "background.js", type: "module" },
    commands: {
      _execute_action: {
        suggested_key: { default: "Ctrl+Shift+L", mac: "Command+Shift+L" },
        description: "Open Even",
      },
    },
    permissions: ["storage", "activeTab", "scripting", "identity", "alarms", "offscreen", "clipboardWrite"],
    host_permissions: [`${api}/*`],
    content_security_policy: {
      extension_pages: [
        "default-src 'self'",
        `connect-src ${api}`,
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
        "font-src 'self'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
      ].join("; "),
    },
  }
}
