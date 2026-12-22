# Even for iPhone and iPad

Even as one native SwiftUI app, like the desktop app: Evi, mail and the
calendar, each a tab (the bar at the bottom on iPhone, at the top on iPad).
Tasks and notes are not in it, and making a task from a mail is switched off
(`EvenMail/Core/Switches.swift`). It talks to the same API and stands on its
own: making an account, the first-run steps, connecting a
mailbox, organizations and the account itself all happen in the app. Only
choosing a plan and paying happen on the web (the app links there and never
takes a payment).

Open `EvenMail.xcodeproj` in Xcode (iOS 18 or later), pick your team under
Signing & Capabilities, and run. The bundle id is `nl.jornboerema.even.mail`.

## How it is put together

| File | What |
| --- | --- |
| `EvenMail/Core/Theme.swift` | The design tokens of `packages/ui/src/styles/globals.css` (light and dark), Inter, Hugeicons as `Icon("archive")`. |
| `EvenMail/Core/Prefs.swift` | Language and theme of this device; `t("Sign out", "Uitloggen")` keeps both languages next to the screen. |
| `EvenMail/Core/API.swift` | The Even API with the session token and the organization shown (`X-Even-Organization`). A request outlives the screen that asked for it. |
| `EvenMail/Core/Auth.swift` | Signing in with a password (and the second step), making an account, a forgotten password; Google, Microsoft, Apple and passkeys go through the account site in the browser (the desktop app's loopback + PKCE flow). The token lives in the keychain. |
| `EvenMail/Core/Orgs.swift` | The account's organizations, the one being looked at, their people and their plan. |
| `EvenMail/Core/Connect.swift` | A provider's sign-in page in a browser sheet, for a mailbox or Moneybird. The API ends the sheet on `evenmail://…` and the app finishes with its own session (`POST /api/mail/connect/:provider/finish`). |
| `EvenMail/Core/Push.swift` | Notifications for new mail: permission, this install's address for the API, and opening the conversation a tapped one is about. The API sends them (`apps/api/src/mail/push-server.ts`) once `APNS_KEY`, `APNS_KEY_ID`, `APNS_TEAM_ID` and `APNS_BUNDLE_ID` are set. |
| `EvenMail/Core/Store.swift` | Mailboxes, lists, actions with undo, sync. The screen changes first, the server after it, as on the web. |
| `EvenMail/Views/Kit.swift` | What every screen is built from: buttons, fields, grouped cards and rows. |
| `EvenMail/Views/AuthView.swift` | Signing in and making an account. |
| `EvenMail/Views/OnboardingView.swift` | The first-run steps of a new account (the web's `/welcome`). |
| `EvenMail/Views/AppShell.swift` | The tabs: Evi first, mail with its unread count, the calendar. |
| `EvenMail/Core/Evi.swift` | Evi's conversations, the answer as it streams in (`API.lines`), and the cards she makes: mail, tasks, a note, an event, a change to the calendar. |
| `EvenMail/Views/Evi/` | The conversation (`EviView.swift`: greeting, field, sources, history), her answers as Markdown (`Markdown.swift`) and the cards (`EviWidgets.swift`). Follows `apps/app-web/src/evi`. |
| `EvenMail/Core/Plan.swift` | The calendars and their events, read live and kept per month; making, changing, deleting and answering change the screen first. Which calendars show and where new events go is kept on the device and told to Evi. |
| `EvenMail/Views/Plan/` | The calendar, laid out like the phone's own (`PlanView.swift`): the months one under the other with their events written in, a day opened from them with the way back in the corner, or the month as a small grid with the day's list under it; three days or a week side by side on request. Holding empty room makes an event there, holding an event moves it. An event, its form and the calendars sheet are in `EventViews.swift`; searching, invitations and an own calendar's name and colour in `PlanSheets.swift`. Calendars of Apple connect with an app-specific password, never through the phone's own calendar store. |
| `EvenMail/Views/MailShell.swift` | What decides the screen (`MailRoot`) and where to go (`Navigator`). For mail: sidebar with the organization picker, list and reader: three columns on iPad, a stack on iPhone. Also the screen for an organization without a plan. |
| `EvenMail/Views/ThreadListView.swift` | A place's conversations: search, pull to refresh, swipe actions, pins, selecting several, emptying the trash. |
| `EvenMail/Views/Settings/` | Settings: account (name, address, password, two-step sign-in, devices, deleting), organizations (people, invitations, plan), mailboxes, signatures (`RichEditor.swift`), notifications, AI, features, sidebar, connections, privacy, appearance. |
| `EvenMail/Views/ConversationView.swift` | Reading, summary or sign-in code, translation, suggested replies, attachments, reply bar. |
| `EvenMail/Views/EmailWebView.swift` | Untrusted mail HTML: scripts off, a strict content policy, nothing kept, links open in the browser. |
| `EvenMail/Views/ComposeView.swift` | New message, reply, forward, drafts, writing with AI, attachments, sending later. |
| `EvenMail/Views/ConversationExtras.swift` | Above a conversation: its parcel or invoice (pay, to Moneybird) and its tasks; the sheet that makes a task for Even doen. |
| `EvenMail/Views/PlaceViews.swift` | Parcels, invoices, scheduled mail and tidying up per sender. |
| `EvenMail/Views/Sheets.swift` | Picking a moment (snooze, send later). |

The web app is the specification: a screen says in its comment which web file
it follows. Words go in both languages. Icons come from `assets/hi`;
`scripts/assets.sh` rebuilds the asset catalog
(needs `rsvg-convert`). Evi's mark (`hi-evi`) has no source there: put it back
after running the script.

## Trying it without an account

`scripts/shot.sh out.png [device-udid] [nl|en] [light|dark]` builds the app,
runs it in a simulator with made-up mail (`EVEN_DEMO=1`, nothing is asked of
the API) and saves a screenshot. `EVEN_SHOW=conversation|compose|reply|ai|attach|todo|snooze|settings|toast|places|parcels|invoices|senders|screener`
opens a screen of the demo. Outside the mail itself: `signin`, `signup`, `welcome`
(with `EVEN_STEP=welcome-screener|welcome-details|welcome-team|welcome-done`), `paywall`,
`mailboxes`, `organization` and `select`. Evi: `evi`, `evi-chat`, `evi-cards`,
`evi-chats`, `evi-thinking`. The calendar: `plan`, `plan-week`, `plan-three`,
`plan-month`, `plan-month-list`, `plan-event`, `plan-new`, `plan-calendars`,
`plan-own`, `plan-search`, `plan-inbox`.

`scripts/touch.sh [device-udid]` touches the demo: it holds, drags and taps in
the calendar (`scripts/touch/PlanTouchTests.swift`) and says what passed. It
needs `xcodegen`, and builds its own throwaway project with a test target.

Other switches (scheme environment, or `SIMCTL_CHILD_…`): `EVEN_API_URL` and
`EVEN_AUTH_URL` for a local API, `EVEN_LANG`, `EVEN_THEME`, and
`EVEN_BLOCK_WRITES=1`, which answers everything but reading locally so a test
run can't change a real account.

## Not there yet

Tasks and notes. In the calendar: moving an event to another day by dragging
(another time on its day works), and stretching one. Live updates (the app looks again every 45 seconds while open instead), rich
text in a message (signatures have it), passkeys and linking Google, Microsoft
or Apple to an account (on the account site), and opening an invitation link
straight in the app (it is pasted under Organizations instead).
