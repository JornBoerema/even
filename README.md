# Even

Monorepo (Turborepo + pnpm) voor de Even-apps. Alle apps delen één account (Better Auth), één database (Prisma op Neon), één API (Hono) en één design system (shadcn/ui, preset `b1HXwyUHA`).

## Structuur

```
apps/
  api/          Hono API (Node): /api/auth/*, todo-, mail-, agenda- (/api/plan) en Evi-endpoints (/api/evi)
  app-web/      app.jornboerema.nl — de Even web-app: Evi, mail, taken, notities en agenda (/evi, /mail, /todo, /notes, /plan), inloggen, het accountportaal en /admin (statistieken, mensen, toegang, builds)
  evi-web/      Evi — chatten met de assistent, de eerste app in de schil; gesprekken per persoon in de database; geen eigen site, `./embed` wordt door de schil geladen
  mail-web/     Even mailen — idem
  todo-web/     Even doen — idem
  notes-web/    Even noteren — idem
  plan-web/     Even plannen — agenda's van de gekoppelde Gmail- en Outlook-mailboxen (live gelezen via de API, niets opgeslagen); idem
  desktop/      Even voor macOS en Windows (Tauri 2): dezelfde schil als app-web
  home/         jornboerema.nl — de website, privacy, voorwaarden en download
  capture-desktop/  Even vastleggen — screenshot-app (Rust + GPUI) voor macOS en Windows
packages/
  ui/           shadcn/ui componenten + globals.css (design tokens) — gedeeld door alle React-apps
  shell/        De Even-schil: balk met apps en één instellingenvenster, gebruikt door app-web en desktop
  db/           Prisma schema, migraties en client
  auth/         Better Auth server-config (`@even/auth/server`) en React-client (`@even/auth/client`)
  email/        Resend + e-mailteksten
  todo-core/    Todo-domein: types, zod-validatie, sortering, optimistic updates (API + alle todo-clients)
  mail-core/    Mail-domein: Gmail en Outlook achter één provider-interface, token-versleuteling
```

Gepland: todo-desktop (Tauri 2 + React), todo-mobile (Expo), screenshot-desktop, password manager. Desktop-apps hergebruiken de Vite-code en `@even/ui`; Expo gebruikt `@even/todo-core` en `@even/auth`.

## Starten

Vereist Node 22.12+ en pnpm 11.

```bash
pnpm install
cp .env.example .env                       # vul in, zie hieronder
pnpm db:deploy                             # migraties toepassen
pnpm dev:app                               # API op :4000, de web-app op :3007
```

### Omgevingsvariabelen (`.env` in de root)

| Variabele | Waarvoor |
| --- | --- |
| `DATABASE_URL` | Neon-branch `dev`, **pooled** (`-pooler` host, `sslmode=require`) |
| `DATABASE_URL_UNPOOLED` | Neon-branch `dev`, **direct**, voor migraties |
| `PROD_DATABASE_URL_UNPOOLED` | Neon-branch `production`, direct. Alleen voor `pnpm db:deploy:prod` |
| `BETTER_AUTH_URL` | Publieke origin van de API, lokaal `http://localhost:4000` |
| `BETTER_AUTH_SECRET` | `openssl rand -hex 32` |
| `MAIL_TOKEN_KEY` | Versleutelt mailbox-tokens (`openssl rand -hex 32`). Kwijt = alle mailboxen opnieuw koppelen |
| `GOOGLE_MAIL_CLIENT_ID`, `GOOGLE_MAIL_CLIENT_SECRET` | Google OAuth-client, redirect `<API>/api/mail/callback/gmail` |
| `MICROSOFT_MAIL_CLIENT_ID`, `MICROSOFT_MAIL_CLIENT_SECRET` | Entra-app (elke organisatie + persoonlijk), redirect `<API>/api/mail/callback/outlook` |
| `AUTH_COOKIE_DOMAIN` | Alleen productie: bv. `.jornboerema.nl`, zodat sessies over subdomeinen gedeeld worden |
| `PASSKEY_RP_ID` | Optioneel: domein waar passkeys bij horen. Standaard `AUTH_COOKIE_DOMAIN` zonder punt, anders de host van `APP_WEB_URL`. Niet meer wijzigen zodra er passkeys zijn |
| `RESEND_API_KEY`, `EMAIL_FROM` | Resend; afzender moet bij een geverifieerd domein horen |
| `NEON_REALTIME_SECRET`, `NEON_REALTIME_URL` | Optioneel realtime via Neon Realtime (live query op `realtime_pings`); zonder synchroniseren clients elke 60 s |

De web-app heeft geen eigen `.env` nodig: lokaal praat hij met `http://localhost:4000`, een productie-build met `https://api.jornboerema.nl` (zie `apps/app-web/vite.config.ts`).

## Even vastleggen (screenshots)

Vanaf 0.3.0 draait de [officiële desktopapp](apps/capture-desktop/native/README.md) op Rust en GPUI. De app staat in de menubalk van macOS of het systeemvak van Windows. Downloaden kan via [jornboerema.nl/download](https://jornboerema.nl/download).

| Actie | macOS | Windows |
| --- | --- | --- |
| Volledig scherm onder de muis | ⌘⇧1 | Ctrl+Shift+1 |
| Gebied selecteren | ⌘⇧2 | Ctrl+Shift+2 |
| Venster kiezen | ⌘⇧3 | Ctrl+Shift+3 |

In Instellingen kies je sneltoetsen, taal, weergave, openen bij inloggen, opslagmap en wat er na een opname gebeurt. Kopieer of bewaar je direct, dan kun je nog vijf seconden op het voorbeeld klikken om het beeld te bewerken. In de editor kopieert ⌘C de opname en sluit het venster. ⌘S bewaart een PNG. Gebruik op Windows Ctrl.

Met `pnpm dev:capture` start je de ontwikkelversie met een eigen gegevensmap. Met `pnpm dev:capture:native --demo` test je alleen de editor. De vorige interface blijft beschikbaar via `pnpm --filter @even/capture-desktop app:legacy`.

### Releases en updates

Verhoog de versie in `apps/capture-desktop/native/Cargo.toml`, het bijbehorende lockbestand en `apps/capture-desktop/package.json`. Een handmatige uitvoering van `capture-release.yml` maakt standaard ondertekende testbestanden. Kies op `main` de optie `publish` om na alle controles de tag en release te maken. Een gepushte tag zoals `capture-v0.3.0` start ook een release na verificatie.

De workflow bouwt de GPUI-app voor Apple Silicon, Intel en Windows x64. De Tauri CLI verpakt het gecompileerde programma met de bestaande app-identiteit en maakt de installatiebestanden voor de vorige updater. De Mac-app wordt ondertekend met Developer ID en genotariseerd door Apple. Bewaar de bestaande sleutel voor `TAURI_SIGNING_PRIVATE_KEY`. De publieke sleutel in `src-tauri/tauri.conf.json` wordt ook door de native updater gebruikt.

De release bevat de vaste downloadnamen voor de website, ondertekende installatiebestanden en een ondertekende `latest.json`. De officiële app zoekt na tien seconden en daarna om de zes uur naar updates. Ze downloadt op de achtergrond en installeert pas na een bewuste herstart via het menu of Instellingen.

## Auth-architectuur

- De API is de enige Better Auth-server. Web-apps praten er rechtstreeks mee met `credentials: "include"`; CORS staat alleen `TRUSTED_ORIGINS` toe en schrijfverzoeken controleren de `Origin`.
- Alle inlogschermen en het accountportaal zijn pagina's van de web-app `app.jornboerema.nl` (`apps/app-web/src/account`, lokaal `:3007`): `/login`, `/signup`, `/forgot-password`, `/reset-password`, `/connect`, `/desktop` en `/account`. Wie uitgelogd een app opent, gaat naar `/login?returnTo=<adres>`. Na inloggen wordt alleen teruggestuurd naar de web-app zelf en naar de website op hetzelfde domein (`isAllowedReturn` in `@even/auth/client`).
- Lokaal delen alle `localhost`-poorten dezelfde cookie. In productie draaien de API en de web-app op subdomeinen van één domein (`api.` en `app.jornboerema.nl`) met `AUTH_COOKIE_DOMAIN`.
- Het accountportaal (`/account`) beheert naam, e-mail, wachtwoord, ingelogde apparaten en account verwijderen. De instellingen van de apps linken ernaar.
- Desktop (Even): de knop "Inloggen via je browser" opent `app.jornboerema.nl/desktop` met een PKCE-challenge en een poort op `127.0.0.1`. Na bevestigen stuurt die pagina een eenmalige code (2 minuten geldig) naar de app, die hem met de verifier inwisselt via `POST /api/auth/desktop/token` (`packages/auth/src/desktop-sign-in.ts`). De app krijgt een eigen sessie als bearer-token.

## Workspaces (todo)

- Elke lijst hoort bij een workspace (bv. "Persoonlijk", "Werk"). Alle leden zien en beheren alle lijsten van die workspace.
- Rollen: **eigenaar** (alles, ook verwijderen), **beheerder** (leden uitnodigen/beheren, naam wijzigen) en **lid** (lijsten bewerken).
- Uitnodigen gaat per e-mail (7 dagen geldig). Accepteren vereist een bevestigd account op hetzelfde adres.
- Elke gebruiker heeft minstens één workspace; de eerste ("Persoonlijk") wordt automatisch gemaakt.
- Een workspace zonder eigenaar (bv. na het verwijderen van diens account) wordt door een databasetrigger opgeruimd.
- Losse lijsten kunnen nog via een openbare link gedeeld worden met mensen zonder account.

## Database

```bash
pnpm db:migrate       # schema gewijzigd → nieuwe migratie maken (dev-branch)
pnpm db:deploy        # migraties toepassen op de dev-branch
pnpm db:deploy:prod   # migraties toepassen op productie
pnpm db:studio
```

Lokaal werken alle apps op de Neon-branch `dev`, een kopie van `production`. De branch bevat echte accounts en mailtokens: acties op een gekoppelde mailbox vanuit de lokale app raken dus nog steeds die echte mailbox. Terugzetten naar de huidige productiestand kan in de Neon-console met *Reset from parent*.

Tabel- en kolomnamen zijn gelijk aan de oude "Even doen"-app, dus bestaande data kan met `pg_dump --data-only` worden overgezet.

## UI-componenten toevoegen

```bash
cd apps/todo-web && pnpm dlx shadcn@latest add <component>
```

Componenten komen in `packages/ui/src/components` en worden geïmporteerd als `@even/ui/components/<naam>`.

## Deployen op Vercel

Vercel-projecten uit deze repo, op subdomeinen van hetzelfde domein (nodig voor de gedeelde login-cookie), bijvoorbeeld:

| Project | Root Directory | Domein |
| --- | --- | --- |
| `even-api` | `apps/api` | `api.jornboerema.nl` |
| `even-app` | `apps/app-web` | `app.jornboerema.nl`: mail, taken en notities (`/mail`, `/todo`, `/notes`), inloggen en account |
| `even-home` | `apps/home` | `jornboerema.nl` (geen env vars nodig) |

Build- en routing-instellingen staan in `apps/*/vercel.json`. De API wordt met tsup gebundeld en draait als één Vercel Function (`apps/api/api/index.js`); de web-app is een statische Vite-build met een SPA-fallback.

**Environment variables — `even-api`**

| Variabele | Waarde |
| --- | --- |
| `DATABASE_URL` | Neon pooled connection string (productie) |
| `BETTER_AUTH_URL` | `https://api.jornboerema.nl` |
| `BETTER_AUTH_SECRET` | `openssl rand -hex 32` (productie-geheim) |
| `APP_WEB_URL` | `https://app.jornboerema.nl` |
| `AUTH_COOKIE_DOMAIN` | `.jornboerema.nl` |
| `MAIL_TOKEN_KEY` | Zelfde waarde als elke omgeving op deze database; anders zijn tokens onleesbaar |
| `GOOGLE_MAIL_CLIENT_ID` / `_SECRET` | Google-client; redirect `https://api.jornboerema.nl/api/mail/callback/gmail` |
| `MICROSOFT_MAIL_CLIENT_ID` / `_SECRET` | Entra-app; redirect `https://api.jornboerema.nl/api/mail/callback/outlook` |
| `RESEND_API_KEY`, `EMAIL_FROM` | zoals lokaal |
| `NEON_REALTIME_SECRET`, `NEON_REALTIME_URL` | optioneel; van de productie-branch |
| `ENABLE_EXPERIMENTAL_COREPACK` | `1` (gebruikt de pnpm-versie uit `packageManager`) |

**Environment variables — `even-todo` en `even-auth`**

| Variabele | Waarde |
| --- | --- |
| `VITE_API_URL` | `https://api.jornboerema.nl` |
| `ENABLE_EXPERIMENTAL_COREPACK` | `1` |

Database-migraties draaien niet tijdens de build. Voer ze uit vóór je deployt: `pnpm db:deploy:prod` (gebruikt `PROD_DATABASE_URL_UNPOOLED`).

Gebruik voor productie een eigen database of Neon-branch. Better Auth versleutelt zijn signeersleutels met `BETTER_AUTH_SECRET`; een database delen met een ander geheim geeft fouten. Preview-deployments op `*.vercel.app` kunnen niet inloggen, omdat de cookie aan het eigen domein gebonden is.

## Controles

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```
