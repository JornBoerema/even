# Even inloggen

De wachtwoordmanager van Even als eigen desktop-app, in Rust met GPUI (`gpui-kit`). De app opent dezelfde kluis als de webversie (`apps/vault-web`) en praat met dezelfde API (`/api/vault`). De API is er niet voor aangepast.

## Zo is de kluis beveiligd

- Alles wordt op dit apparaat versleuteld met een sleutel uit het hoofdwachtwoord (Argon2id). De API krijgt alleen versleutelde data en een bewijs van het wachtwoord, nooit het wachtwoord, de herstelsleutel of de inhoud.
- De Even-login zegt alleen van wie de kluis is. Hij opent de kluis niet: dat doet het hoofdwachtwoord, op elk apparaat opnieuw.
- Sleutels en geopende items staan alleen in het geheugen. Vergrendelen of afsluiten wist ze. Op schijf staan alleen het sessietoken van Even (`session`, alleen leesbaar voor de gebruiker) en voorkeuren zoals thema, taal, vergrendeltijd en de plek van het venster.
- Een gekopieerd geheim verdwijnt na 30 seconden van het klembord, en direct bij vergrendelen, uitloggen of afsluiten. Op macOS krijgt de kopie het kenmerk `org.nspasteboard.ConcealedType`, zodat klembordmanagers hem niet bewaren.

Voeg nooit een pad toe waarlangs een wachtwoord, sleutel of geopend item op schijf, in een log of bij de API terechtkomt.

## Starten

Voer deze commando's uit in de hoofdmap van de repository. Rust en, op macOS, de Metal-toolchain van Xcode zijn nodig.

| Commando | Resultaat |
| --- | --- |
| `pnpm dev:inloggen` | De ontwikkelversie starten |
| `pnpm test:inloggen` | Alle tests van de app en van `core/` draaien |
| `pnpm bundle:inloggen` | Een lokaal ondertekende Mac-app maken in `apps/vault-desktop/target/bundle/Even inloggen.app` |

De ontwikkelversie bewaart sessie en voorkeuren in een eigen map (`nl.jornboerema.inloggen.dev`), maar praat standaard met de **live** API. Gebruik voor een lokale API:

```sh
EVEN_API_URL=http://localhost:4000 EVEN_AUTH_URL=http://localhost:3007 pnpm dev:inloggen
```

## Opbouw

| Pad | Inhoud |
| --- | --- |
| `core/` | De cryptografie en het itemformaat, gelijk aan `packages/vault-core` |
| `src/vault.rs` | De open kluis: sleutels, items en de aanroepen naar `/api/vault` |
| `src/shell.rs` | Het venster: inloggen bij Even, daarna de kluis |
| `src/gate.rs` | Kluis instellen, ontgrendelen, herstellen en de herstelsleutel tonen |
| `src/vault_view/` | Zijbalk, lijst, item, bewerken, generator en beveiliging |
| `src/auth.rs`, `src/api.rs` | Inloggen via de browser en de HTTP-client |
| `src/ui.rs`, `src/theme.rs` | Bouwstenen en kleuren, gelijk aan `packages/ui` |

Alle tekst staat in het Engels en Nederlands naast het scherm dat hem toont: `t("Sign out", "Uitloggen")`.

## Hetzelfde formaat als het web

`core/` en `packages/vault-core` moeten byte voor byte hetzelfde doen. Drie vaste bestanden in `core/tests/fixtures/` bewaken dat:

| Bestand | Gemaakt door | Gecontroleerd door |
| --- | --- | --- |
| `web.json` | `packages/vault-core` | `core/tests/web.rs` opent deze kluis |
| `rust.json` | `core/` | `packages/vault-core/test/rust.test.ts` opent deze kluis |
| `requests.json` | de app, tegen de nep-API in `src/fake_api.rs` | `rust.test.ts` keurt elk verzoek met de schema's van de API |

Maak ze opnieuw na een wijziging aan het formaat:

```sh
VAULT_FIXTURE=write pnpm --filter @even/vault-core test
cd apps/vault-desktop
cargo test -p even-vault-core --test web -- --ignored
VAULT_FIXTURE=write cargo test
```

## Kijken zonder klikken

`scripts/shot.sh` start de ontwikkelversie achter alle andere vensters, bewaart een afbeelding van het venster en sluit de app weer. Met `EVEN_DEMO` toont de app een scherm met verzonnen inhoud en zonder API:

```sh
cd apps/vault-desktop && cargo build
EVEN_DEMO=open EVEN_DEMO_VIEW=item EVEN_THEME=dark EVEN_LANG=nl scripts/shot.sh /tmp/item.png
```

`EVEN_DEMO` kent `signin`, `waiting`, `loading`, `failed`, `setup`, `unlock`, `recover` en `open`. Voor de open kluis kiest `EVEN_DEMO_VIEW` uit `item`, `edit`, `new`, `generator`, `bin`, `delete`, `security`, `renew`, `key` en `lock`. De demo zit alleen in de ontwikkelversie.

## Iconen

De iconen in `assets/hi/` komen uit Hugeicons. Voeg een naam toe aan de lijst in `scripts/icons.mjs` en voer `node apps/vault-desktop/scripts/icons.mjs` uit in de hoofdmap.

## Nog niet gebouwd

- Koppeling met de browserextensie
- Automatische updates, notarisatie en een releaseworkflow
- Windows en Linux (de code is er niet op getest)
- Herstelsleutel printen, items importeren en eigen velden of wachtwoordgeschiedenis bewerken
