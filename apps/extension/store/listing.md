# Chrome Web Store listing

What goes in each field of the developer dashboard. The zip comes from `pnpm --filter @even/extension package:store`, the pictures are in `images/`.

## Store listing

Language: English. Category: Tools.

**Description**

> Even inloggen fills in your logins when you ask it to. It works with the free Even inloggen app on your Mac, which holds your vault.
>
> REQUIRES THE MAC APP
> Install Even inloggen on your Mac before using this extension. Windows, Linux and ChromeOS are not supported.
> Get the app at https://jornboerema.nl/download
>
> WHAT YOU CAN DO
> • See which logins match the site you’re visiting and choose one to fill in.
> • Fill in a two-factor authentication code with your login.
> • Create and use passkeys.
> • Save a new login after signing in or update a password you’ve changed.
> • Remember which sites you sign in to with Google or another provider.
> • Scan a two-factor authentication QR code directly on the page.
> • Generate strong passwords.
>
> HOW YOUR VAULT WORKS
> • Unlock your vault in the Mac app to use it in Chrome. When you lock the app, the extension locks too. There’s no separate sign-in.
> • The extension talks to the app on your Mac. The app handles syncing your encrypted vault.
> • The extension keeps vault items in memory while your vault is open.
> • Choose a login to fill it in on a matching site.
> • The Mac app encrypts your vault on your computer using your master password and secret key.
>
> Even inloggen is available in English and Dutch.

**Pictures:** icon `public/icons/128.png`; screenshots `images/1-bar.png`, `images/2-list.png`, `images/3-login.png`; small promo tile `images/promo-440x280.png`.

**Home page:** `https://jornboerema.nl` · **Support:** `https://jornboerema.nl/download`

## Privacy

**Single purpose**

> Help people sign in to websites by filling and saving credentials from their Even inloggen vault on their Mac.

**Why each permission is needed**

| Permission | Text |
| --- | --- |
| `storage` | Keeps vault entries and pending sign-in steps in chrome.storage.session so they remain available when the popup closes. The extension clears cached vault entries when it detects the vault has locked or the Mac app is unavailable. |
| `tabs` | Reads the current tab URL to match credentials to the site, show the matching logins and check the destination before filling. The extension does not build a browsing history. |
| `activeTab` | When the user chooses to scan a two-factor QR code, the extension captures the visible part of the active tab. It decodes the image locally and discards it. |
| `scripting` | Injects the bundled sign-in script on demand into a matching tab that was already open when the extension was installed or updated, so the user can fill a login without reloading the page. |
| `alarms` | Schedules clipboard clearing 30 seconds after copying a secret and checks once a minute whether the vault in the Mac app is still open. |
| `offscreen` | The service worker opens a temporary offscreen document to copy a two-factor code or clear the clipboard. It closes the document after writing. |
| `clipboardWrite` | Copies a vault field when the user presses Copy, makes a two-factor code available on the clipboard during sign-in and clears the clipboard after a delay. |
| `nativeMessaging` | Communicates with the local Even inloggen Mac app to check the lock state, retrieve vault entries, save credentials and handle passkeys. The app manages vault encryption and synchronization. |
| `privacy` | When the user selects Even inloggen as their password manager, the extension disables Chrome's password-saving prompts and address autofill to prevent competing suggestions. Turning the option off returns control of both settings to Chrome. |
| Host access | Sign-in forms can appear on any HTTPS site and on local development sites at localhost or 127.0.0.1. The extension checks the site address, detects sign-in fields, form submissions and provider button clicks, and handles passkey requests. This lets it offer matching logins, fill a login on request, complete the two-factor step and offer to save or update a login. |

**Data use**

The draft discloses six categories, including data handled on the Mac. See [Google's user data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq).

- Personally identifiable information covers usernames and email addresses.
- Financial and payment information covers payment cards shown in the vault.
- Authentication information covers passwords, passkeys and two-factor codes.
- Web history covers site addresses used for login matching and temporary sign-in state. The extension does not keep a browsing log.
- User activity covers sign-in submissions and clicks on provider buttons.
- Website content covers sign-in fields and the visible tab when the user requests a QR scan.

The three limited-use declarations are checked. The extension uses bundled code only.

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
