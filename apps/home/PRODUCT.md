# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Dutch entrepreneurs, freelancers and small agencies who run their work mail on Outlook / Microsoft 365 and process a lot of it every day. They arrive from a LinkedIn post or a referral and want to know in seconds what this is, what it costs, and whether it is a serious, trustworthy party to hand their mailbox to.

## Product Purpose

Even is a family of small apps for everyday work, made in the Netherlands. The paid product is Even mailen: a fast mail app on top of the mailbox you already have. The website (jornboerema.nl) exists to turn a visitor into someone who starts the 14-day trial. First goal: 100 users.

## Positioning

- Outlook first. Most fast mail apps are built for Gmail; Dutch small business sits on Microsoft 365.
- Dutch: interface, support and invoice with VAT, from a Dutch sole proprietorship.
- European and private: the app runs in Frankfurt, the mailbox stays with Microsoft or Google, and no language model is trained on your mail.
- One subscription, Even Pro, covers mail, the assistant Evi and the calendar (Even plannen). Even doen (tasks) and Even noteren (notes) are free. Teams: one subscription per organisation, 25 euro per person.
- "Even" is Dutch for "just a moment", which is how long each thing should take.

## Operating Context

The visitor is at a desk, mid-workday, usually with Outlook open in another tab. The app itself is keyboard-driven and runs in the browser, as a desktop app (macOS and Windows) and on iPhone/iPad.

## Capabilities and Constraints

Even mailen, real today: connects Outlook and Gmail mailboxes (several at once), shared Outlook mailboxes and split-off group addresses; keyboard shortcuts for everything, each one changeable; command search; screener for new senders; snooze; send later; unsubscribe button; turn a mail into a task; parcel tracking from mail; invoices from mail, optionally on to Moneybird; signatures.

Evi, real today: the assistant (never called "AI" on the site or in the app). In mail: summary of a conversation, reply suggestions, help with writing (⌘J), translation. As its own app (/evi, first in the app): a conversation that searches mail (only mailboxes the user opts in), tasks, notes and calendar, answers with links to the source, adds tasks and notes at once with undo, and only prepares mails and events for the user to send.

Even plannen, real today: Outlook, Google and iCloud calendars plus calendars kept by Even itself; day/week/month, invitations.

- Outlook is open to everyone. Gmail is invite-only until Google's verification is done.
- Even Pro: 25 euro per month or 240 euro per year, VAT included. 14 days free trial.
- Even doen and Even noteren: free. Even chatten is not built yet and is not on the site.
- Even inloggen, real today: a free password manager, an app of its own for macOS (no subscription, no organisations) with a browser extension for Chromium browsers, from /download. Encrypted on the computer; Even can't read it.
- Organisations: members, invitations, one invoice per organisation, seats follow the members.
- iPhone/iPad app exists on TestFlight only; the site does not offer it yet.
- Site is plain HTML and CSS in a Vite multi-page app (`apps/home`), with /privacy, /terms and /download beside it (the admin lives at app.jornboerema.nl/admin). Dutch and English; language follows the browser, with a switch.
- Domain stays jornboerema.nl for now; the site is for "Even", not for the person.
- The apps, sign-up, sign-in and the account all live on app.jornboerema.nl (mail at /mail).

## Brand Commitments

- Name: Even. Apps are "Evi", "Even mailen", "Even doen", "Even noteren", "Even plannen". The assistant is Evi; the site never says "AI".
- The orange accent (#f07a2b) and the Even icon (orange rounded square with a pale dot, `public/icon.svg`) stay. Everything else of the old look may be replaced.
- Voice: plain, calm, a little dry. Not a standard SaaS template, not loud or hype, not corporate and stiff.

## Evidence on Hand

- The real app and its design tokens (`packages/ui/src/styles/globals.css`, `apps/mail-web/src/mail.css`).
- No customers, testimonials, press, benchmarks or user counts yet. Do not invent any.
- No screenshots or video yet. Any inbox shown on the site is an authored demonstration with made-up mail.
- Legal: sole proprietorship Jorn Boerema, Snellingerdijk 30, 8431 EN Oosterwolde, KvK 42064465, VAT NL005468091B10, support@jornboerema.nl.

## Product Principles

1. Mail sells; the rest comes along.
2. Show the app doing its job rather than describing it.
3. Say what it costs and who is behind it, plainly.
4. Promise nothing that is not built.
