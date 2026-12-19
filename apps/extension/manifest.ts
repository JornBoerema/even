/**
 * The extension's manifest, written into the build by vite.config.ts.
 *
 * What it may do is kept as small as the job allows:
 * - one small content script (src/content.ts) that looks for sign-in fields and
 *   shows Even's bar above the page. It never holds anything from the vault
 *   until you press the button, and then only the one login for that very site;
 * - one script in the page itself (src/passkeys.ts), which passes a site's question for
 *   a passkey on to Even. It holds nothing, and the browser's own passkeys stay behind it;
 * - the bar itself is a page of the extension in a frame (pill.html): the site
 *   around it can neither read it nor press its button;
 * - it may call no host at all: everything of the vault comes from the Even
 *   inloggen app on this computer (src/lib/app.ts), which the browser starts for
 *   this extension alone;
 * - its own pages may load nothing from anywhere else (content_security_policy).
 */

/** Where the bar may show: secure sites, and this computer itself. */
const SITES = ["https://*/*", "http://localhost/*", "http://127.0.0.1/*"]

/**
 * The icons are the app's mark (apps/vault-desktop/assets/brand/inloggen.svg), made with
 *   for s in 16 32 48 128; do rsvg-convert -w $s -h $s assets/brand/inloggen.svg -o ../extension/public/icons/$s.png; done
 */

/** Pins the id of a build loaded from disk, the one the app lets in (apps/vault-desktop/src/browser.rs). A public key; the store gives its own. */
const DEV_KEY =
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEApcGnGmrTxtJHqwEnzVQD7wKqqblaeqsji4KPuyFZ034cEPOv0VTVochbiMLhi+G3D/2C1VVkzeZ4ZXh208bymi1exiLckiQKbiQzTehkGbURS1y9LIAzEOVnA2BscyH1Q54De5io//xLtwlZ6QML5zWy/X33cQqUCmDY0+TGHZuazJPA0CUAr2Dhd1nAsoi0yDmjsDlRxKVW4/1auSKWaTFC4gtvzRaXnwA2w7UiE5MRNeLeCdHNKG1XlegsgmAp9eUPV3UNUIvN4NClSC50gbdasT9LCh10q/RdMTM6jjdxKYwWKwCiWx6//4xeHYnUnUjqAiI/nir8yhLsZ+8tIwIDAQAB"

export function manifest({ version, store }: { version: string; store: boolean }) {
  return {
    manifest_version: 3,
    name: "Even inloggen",
    description: "Your vault beside every site: fill in a login when you ask for it. Works with the Even inloggen app on this computer.",
    version,
    ...(store ? {} : { key: DEV_KEY }),
    minimum_chrome_version: "120",
    icons: { 16: "icons/16.png", 32: "icons/32.png", 48: "icons/48.png", 128: "icons/128.png" },
    action: { default_popup: "popup.html", default_title: "Even inloggen" },
    background: { service_worker: "background.js", type: "module" },
    commands: {
      _execute_action: {
        suggested_key: { default: "Ctrl+Shift+L", mac: "Command+Shift+L" },
        description: "Open Even inloggen",
      },
    },
    // tabs: to know which site a tab shows, so a login is only ever offered on its own site.
    // nativeMessaging: to ask the Even inloggen app on this computer for its open vault (lib/app.ts).
    permissions: ["storage", "tabs", "activeTab", "scripting", "alarms", "offscreen", "clipboardWrite", "nativeMessaging", "privacy"],
    content_scripts: [
      // In the page's own world, before the page's scripts: that is where a site asks for a passkey.
      { matches: SITES, js: ["passkeys.js"], run_at: "document_start", world: "MAIN" },
      { matches: SITES, js: ["content.js"], run_at: "document_idle" },
    ],
    web_accessible_resources: [{ resources: ["pill.html", "assets/*", "icons/*"], matches: SITES }],
    content_security_policy: {
      extension_pages: [
        "default-src 'self'",
        "connect-src 'none'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
        "font-src 'self'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        // Only pill.html can be reached from a site at all (web_accessible_resources).
        "frame-ancestors https: http://localhost:* http://127.0.0.1:*",
      ].join("; "),
    },
  }
}
