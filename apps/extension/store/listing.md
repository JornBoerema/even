# Chrome Web Store listing

What goes in each field of the developer dashboard. The zip comes from `pnpm --filter @even/extension package:store`, the pictures are in `images/`.

## Store listing

Language: English. Category: Tools.

**Description**

> Even inloggen fills in your logins when you ask for it. It works together with the free Even inloggen app on your Mac, which holds your vault.
>
> YOU NEED THE APP
> This extension works on a Mac, with the Even inloggen app installed. It does nothing on Windows, Linux or ChromeOS. Get the app at https://jornboerema.nl/download
>
> WHAT IT DOES
> • Shows the login that belongs to the site you are on, and fills it in when you press the button.
> • Fills in the two-factor code that goes with that login.
> • Uses and saves passkeys.
> • Offers to save a new login after you sign in, or to update a changed password.
> • Remembers that you sign in to a site with Google or another provider.
> • Scans the QR code of two-factor sign-in from the page.
> • Makes strong passwords.
>
> HOW IT HANDLES YOUR VAULT
> • The extension has no account and no sign-in of its own. It is open while your vault is open in the app, and locks when the app does.
> • It makes no connection to the internet. Everything comes from the app on your own computer.
> • It writes nothing from your vault to disk. What it shows stays in memory.
> • A site only gets the login you chose for it, and only on the address that login belongs to.
> • Your vault is encrypted on your computer with your master password and your secret key. Even can't read it.
>
> Even inloggen is available in English and Dutch.

**Pictures:** icon `public/icons/128.png`; screenshots `images/1-bar.png`, `images/2-list.png`, `images/3-login.png`; small promo tile `images/promo-440x280.png`.

**Home page:** `https://jornboerema.nl` · **Support:** `https://jornboerema.nl/download`

## Privacy

**Single purpose**

> Filling in and saving the sign-in details from the user's Even inloggen vault on the websites they visit.

**Why each permission is needed**

| Permission | Text |
| --- | --- |
| `storage` | Holds the open vault's items and the state of a sign-in in chrome.storage.session, in memory only, while the vault is open in the app. Nothing from the vault is written to disk. |
| `tabs` | Reads the address of the tab, to show only the logins that belong to that site and to refuse to fill a login in on any other site. |
| `activeTab` | Takes a picture of the visible tab when the user presses "Scan a two-factor QR code", to read the QR code in it. The picture is read on the computer and dropped. |
| `scripting` | Puts the sign-in helper in a tab that was already open when the extension was installed or updated, so the user can fill in a login there without reloading. |
| `alarms` | Takes a copied password off the clipboard after 30 seconds, and checks every minute that the vault is still open in the app. |
| `offscreen` | A service worker has no clipboard. An offscreen document writes the two-factor code to the clipboard and clears a copied password from it. |
| `clipboardWrite` | Copies a username, password or two-factor code when the user presses the copy button, and the two-factor code when a login is filled in. |
| `nativeMessaging` | Talks to the Even inloggen app on the same computer, which holds the vault. This is the extension's only source of data: it makes no network requests. |
| `privacy` | Lets the user make Even inloggen the default password manager, with a switch in the settings. That turns off Chrome's own offer to save passwords and its address autofill; switching it off gives both back to Chrome. |
| Host access (`https://*/*`, localhost) | A password manager has to work on whichever site the user has an account for. The content script looks for sign-in fields and shows a bar there. It fills in a login only after the user presses a button, and only on the site that login belongs to. A second script passes the site's question for a passkey on. |

**Remote code:** No, I am not using remote code.

**Data use.** Tick these four: personally identifiable information (usernames and e-mail addresses), financial and payment information (cards kept in the vault are shown in the extension), authentication information, website content (sign-in fields, and the QR code when asked). Leave web history off: no record of visited sites is kept. Then tick the three statements at the bottom.

**Privacy policy:** `https://jornboerema.nl/privacy`

## Test instructions for the reviewer

Make a vault just for this, never a real one. Its e-mail address, secret key and master password go in the dashboard and nowhere else: this repository is public.

> The extension needs the Even inloggen app for macOS 12.3 or later.
> 1. Download the app from https://jornboerema.nl/download, drag it to Applications and open it.
> 2. Sign in with the e-mail address, secret key and master password below. The vault opens.
> 3. Click the extension's icon: it shows the same vault. No separate sign-in is needed.
> 4. Open the site of the login "Test" in the vault. A bar appears at the top; press "Sign in" and the fields are filled in.
> 5. Choose "Lock Vault" in the app: the extension locks too.
>
> E-mail address: …
> Secret key: …
> Master password: …
