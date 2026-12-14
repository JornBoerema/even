/**
 * The Even browser extension (apps/extension), by its id in the browser. Only these
 * may be signed in through the account site and call the API as a front-end.
 *
 * The first is the build loaded from disk: its id follows from the `key` in its
 * manifest. The Chrome Web Store gives a published extension an id of its own;
 * add that one here when it exists.
 */
export const EXTENSION_IDS = ["beadehgmibbaoajfcjgdppgomdojdlki"]

export const isExtensionId = (id: string) => EXTENSION_IDS.includes(id)

/** The origin an extension's requests carry. */
export const extensionOrigins = () => EXTENSION_IDS.map((id) => `chrome-extension://${id}`)

/**
 * Where the browser hands a sign-in back to an extension: an address the browser
 * keeps for that extension alone (chrome.identity), never a real site.
 */
export const extensionCallback = (id: string) => `https://${id}.chromiumapp.org/callback`
