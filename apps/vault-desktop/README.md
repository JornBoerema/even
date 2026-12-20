# Even inloggen

De wachtwoordmanager van Even als eigen desktop-app, in Rust met GPUI (`gpui-kit`). De kluis heeft een eigen slot: hij gaat open met e-mailadres, geheime sleutel en hoofdwachtwoord, zonder in te loggen bij Even. De app praat met `/api/vault`.

## Zo is de kluis beveiligd

- Alles wordt op dit apparaat versleuteld. De sleutel komt uit het hoofdwachtwoord (Argon2id) en de geheime sleutel samen. De API krijgt alleen versleutelde data en een bewijs van die twee, nooit het wachtwoord, de geheime sleutel, de herstelsleutel of de inhoud.
- De geheime sleutel is willekeurig, wordt door de app gemaakt en is op elk apparaat van dezelfde kluis gelijk. Een gelekte database is er zonder niet mee te kraken, hoe zwak het hoofdwachtwoord ook is.
- Het Even-account opent de kluis niet. Een Even-sessie is één keer nodig: om een nieuwe kluis aan te maken, of om een oudere kluis (zonder geheime sleutel) een eigen slot te geven. Daarna weigert de API die kluis voor elke Even-sessie, dus ook voor de Even-app.
- Sleutels en geopende items staan alleen in het geheugen. Vergrendelen of afsluiten wist ze.
- Een gekopieerd geheim verdwijnt na 30 seconden van het klembord, en direct bij vergrendelen, uitloggen of afsluiten. Op macOS krijgt de kopie het kenmerk `org.nspasteboard.ConcealedType`, zodat klembordmanagers hem niet bewaren.

Voeg nooit een pad toe waarlangs een wachtwoord, sleutel of geopend item op schijf, in een log of bij de API terechtkomt. De enige uitzondering is de geheime sleutel hieronder: die opent alleen niets.

## Wat er op schijf staat

Alle bestanden staan in de datamap van de app en zijn alleen leesbaar voor de gebruiker (`0600`).

| Bestand | Inhoud |
| --- | --- |
| `device.json` | E-mailadres, geheime sleutel en het sessietoken van de kluis. Hierdoor vraagt een gekoppeld apparaat alleen om het hoofdwachtwoord. "Uitloggen op dit apparaat" wist het |
| `pending.json` | De geheime sleutel van een kluis die net wordt aangemaakt of verhuisd, tot de API het slot kent. Zo gaat hij niet verloren als de app halverwege stopt |
| voorkeuren | Thema, taal, vergrendeltijd, de plek van het venster, of de browserextensie erbij mag en of de app in de menubalk staat |
| `browser.sock` | Geen inhoud: het loket waar de browserextensie aanklopt zolang de app draait (zie hieronder) |

## In de menubalk

Sluit je het venster, dan gaat de app uit het Dock en draait ze verder achter het icoon in de menubalk (`src/menu_bar.rs`). De browserextensie blijft dus werken, en de kluis gaat op slot na de gekozen tijd. Het menu opent het venster, vergrendelt de kluis, opent de instellingen en stopt de app; het toont nooit iets uit de kluis. Uitzetten kan onder Instellingen, Weergave: dan blijft een gesloten app in het Dock. Dat doet ze ook als het venster schermvullend was. ⌘Q stopt de app echt.

## Starten met de Mac

De eerste keer dat er een kluis opengaat, zet een uitgebrachte versie zichzelf bij de inlogonderdelen van macOS (`src/login_item.rs`). Daarna is het aan de gebruiker: de schakelaar staat onder Instellingen, Weergave, en uitzetten in Systeeminstellingen telt ook. Zo gestart opent de app geen venster, alleen het icoon in de menubalk, en is de kluis op slot. Vanaf macOS 13. `scripts/login-item-test.sh` controleert of macOS de app op de lijst zet en er weer af haalt; `EVEN_DEMO_AT_LOGIN=1` start de ontwikkelversie alsof de Mac dat deed.

## De browserextensie

De extensie (`apps/extension`) heeft geen eigen inlog, geen sleutels (ook niet die van passkeys) en geen toegang tot de API. Ze toont wat de kluis in deze app open heeft, en gaat mee op slot. Uitzetten kan onder Instellingen, Browserextensie: dan weet geen browser meer van de app.

Zo loopt een vraag:

1. De extensie vraagt de browser om de helper `nl.jornboerema.inloggen` (`chrome.runtime.sendNativeMessage`). De app meldt die helper bij de start aan bij Chrome, Arc, Dia, Brave en Edge, alleen voor de eigen extensie.
2. De browser start daarvoor het programma van de app zelf, met het adres van de extensie als argument (`browser::run_as_helper_if_asked`). Die helper controleert dat een browser hem startte (codehandtekening) en dat het de eigen extensie is.
3. De helper geeft de vraag door aan de draaiende app via `browser.sock`. De app antwoordt alleen een helper die hetzelfde programma is.
4. Het venster antwoordt (`Shell::asked`, `vault_view/browser.rs`).

Wat de kluis verlaat is verzegeld. Extensie en app spreken per gesprek een sleutel af (X25519, `core/src/browser.rs`, gelijk aan `packages/vault-core/src/browser.ts`); items en wat er opgeslagen moet worden gaan alleen daarmee versleuteld heen en weer. De helper en de browser ertussen zien dus alleen de staat van de kluis (open, op slot), het e-mailadres en versleutelde data. Opslaan doet de app: zij verzegelt het item met de kluissleutel en stuurt het naar de API.

De items lezen telt niet als gebruik van de kluis; de extensie gebruiken en iets opslaan wel. Zo houdt een open browser de kluis niet eeuwig open.

De app laat de extensie uit de zip en die uit de Chrome Web Store toe. De twee ID's staan in `EXTENSION_IDS` in `src/browser.rs`. De browser, de helper en de app gebruiken dezelfde lijst.

De ontwikkelversie en de uitgebrachte app melden zich onder dezelfde naam aan. De browser praat met de versie die het laatst is gestart. `scripts/link-check.sh` controleert beide ID's met de echte app en de demokluis, op een eigen socket.

## Tweestapscodes

Een login bewaart het geheim achter een tijdcode (TOTP) als elk ander veld, versleuteld. App en extensie rekenen de code er zelf uit.

| Waar | Zo komt het geheim erin |
| --- | --- |
| Extensie | "QR-code voor tweestaps scannen" leest de QR-code van de pagina in beeld (`apps/extension/src/lib/qr.ts`) |
| App | Bij het bewerken van een login: de QR-code op het scherm scannen (macOS), een afbeelding kiezen of een afbeelding in het veld plakken (`src/qr.rs`) |
| Beide | De geheime sleutel of het `otpauth://`-adres plakken |

De QR-code bevat het geheim zelf. Een schermbeeld blijft daarom in het geheugen en wordt na het lezen weggegooid; schrijf het nooit naar schijf. De app ziet ook wat achter haar eigen venster staat. macOS vraagt daarvoor toestemming voor schermopname.

De extensie vult de code in (`apps/extension/src/lib/fill.ts`), in één veld of in een rij vakjes:

- Vraagt een pagina om een code, dan biedt de balk "Code invullen" aan voor logins die er een hebben.
- Heeft de extensie net op verzoek het wachtwoord ingevuld, dan vult ze de code op de volgende stap vanzelf in: één keer, binnen drie minuten, in hetzelfde tabblad en alleen op de site van die login.
- Een pagina krijgt alleen de code, nooit het geheim.

## Installatiescherm

`scripts/disk-image.mjs` maakt de dmg met de achtergrond en indeling uit `assets/dmg`. Wijzig je `background.svg` of `scripts/dmg-look.py`, draai dan `sh scripts/dmg-look.sh` en commit wat dat maakt. De app moet `Even inloggen.app` blijven heten: de indeling kijkt naar die naam.

## Soorten items

Login, wachtwoord, veilige notitie, kaart, API-gegevens en database. De soorten staan in `core/src/items.rs` en `packages/vault-core/src/items.ts` en moeten gelijk blijven. Wachtwoord, API-gegevens en database komen in de zijbalk zodra er een is. De extensie toont en kopieert ze. Invullen doet ze alleen logins.

Het formulier (`src/vault_view/editor.rs`) ziet eruit als het item zelf: regels in kaarten, met `ui::form_card` en `ui::FormRow`. Een datum kies je in een eigen kalender (`src/date_picker.rs`), bij een kaart alleen de maand. De soort database komt uit de lijst `ENGINES` in `core/src/items.rs`. Een soort die daar niet in staat blijft bewaard.

## Eigen velden

Een login, notitie of kaart krijgt eigen velden: tekst, wachtwoord, website, e-mail, telefoon of datum. Het veld heeft een naam en een waarde en wordt met het item versleuteld. `Field.kind` in `core/src/items.rs` zegt de soort; een soort die deze versie niet kent wordt als tekst getoond en blijft bewaard. Een datum staat als `JJJJ-MM-DD` in het item. Zoeken kijkt ook in eigen velden, van een wachtwoord alleen naar de naam.

## Inloggen met Google en andere diensten

Een login bewaart met welke dienst je inlogt (`signIns`: Google, Apple, Microsoft, GitHub en meer), met of zonder wachtwoord. Er staat alleen welke dienst het is en, als je dat invult, welk account. Er komt geen sleutel of token aan te pas. De lijst staat op twee plekken die gelijk moeten blijven: `PROVIDERS` in `core/src/items.rs` en `packages/vault-core/src/providers.ts`.

Toevoegen kan in de app, onder "Inloggen met". De extensie doet het zo (`apps/extension/src/lib/providers.ts`):

- Druk je op een site op "Inloggen met Google" en vraagt de site daarna niet meer om in te loggen, dan biedt de balk aan dat te bewaren. Heeft de kluis precies één login voor die site, dan komt het daarbij. Anders wordt het een nieuwe login.
- De volgende keer zegt de balk met welke dienst je hier inlogt. "Inloggen" drukt dan op de eigen knop van de site.
- Een knop telt alleen als zijn hele tekst over inloggen met die dienst gaat. Een artikel over inloggen met Google telt dus niet.
- Googles eigen knop staat soms in een frame van Google. Die kan de extensie niet indrukken: de balk vraagt dan om dat zelf te doen.
- Welk Google-account het was kan de extensie niet zien.

## Passkeys

De app is zelf de passkey-authenticator; de extensie is alleen de weg erheen. De app maakt de privésleutel, bewaart hem versleuteld in de login en zet er zelf de handtekening mee (`core/src/passkey.rs`, ES256). De extensie en de site krijgen hem nooit: `browser::Entry::new` laat hem weg uit alles wat naar de extensie gaat.

1. Een site vraagt om een passkey (`navigator.credentials`). `apps/extension/src/passkeys.ts` draait in de pagina zelf en geeft die vraag door.
2. De balk vraagt waar een nieuwe passkey heen moet, of met welke je inlogt. Zonder druk op de knop gebeurt er niets.
3. De app controleert of de passkey bij het adres van de pagina hoort, zoals de browser dat opgeeft. Een passkey van `example.com` werkt ook op `login.example.com`, maar nooit op een andere site.
4. Een nieuwe passkey wordt eerst opgeslagen. Pas daarna hoort de site ervan, zodat er geen passkey bestaat die niemand bewaarde.

De browser neemt het over met zijn eigen passkeys als je de balk sluit, als de kluis niets voor de site heeft, als de app niet draait en als de site om een fysieke beveiligingssleutel vraagt.

Vraagt een site om verificatie van de gebruiker, dan meldt de app die altijd als gedaan: de kluis is geopend met het hoofdwachtwoord en je drukte op de knop. De app vraagt het wachtwoord niet opnieuw.

Verwijderen kan bij het bewerken van de login. De extensie kan passkeys niet wijzigen of weghalen.

## Kluizen

Een kluis is een groep items in de zijbalk. Alle kluizen gaan samen open met hetzelfde hoofdwachtwoord; ze hebben geen eigen sleutel. Een kluis delen met iemand anders kan daarom nog niet.

- De server weet niet dat er kluizen zijn. Een kluis is een versleuteld item van het type `vault` met alleen een naam, en elk item bewaart in zijn eigen versleutelde inhoud bij welke kluis het hoort (`group`).
- Een item staat in één kluis of in geen. Alles staat ook onder Alle items.
- Een kluis verwijderen gooit geen items weg. Ze staan daarna in geen kluis, en komen terug als je het verwijderen ongedaan maakt.
- Wat de extensie bewaart, komt in geen kluis. De extensie kan een item ook niet verplaatsen.

## Delen met een link

Een login, notitie of kaart delen maakt een kopie, versleuteld met een sleutel die alleen in de link staat: `https://app.jornboerema.nl/share/<id>#<geheim>`. Wat achter de `#` staat stuurt een browser nooit mee, dus de server kan de kopie niet openen (`core/src/share.rs`, `packages/vault-core/src/share.ts`).

- Wie de hele link heeft, kan de kopie lezen, zonder account. Daarom stopt een link na een uur, een dag of een week, en standaard ook zodra hij één keer geopend is.
- De pagina (`apps/vault-web/src/share.tsx`) haalt het geheim meteen uit de adresbalk en opent pas na een druk op de knop. Een app die links vooraf ophaalt, verbruikt hem dus niet. Het id alleen, zoals het in een log kan staan, opent en verbruikt ook niets.
- Tweestapscodes, de pincode van een kaart, en notities bij een login of kaart gaan alleen mee als je dat aanzet. Een veilige notitie gaat altijd in zijn geheel. Passkeys, eerdere wachtwoorden en de kluis waar het item in staat gaan nooit mee.
- De link is één keer te zien en wordt nergens bewaard. In hetzelfde venster zie je welke links er zijn en of ze geopend zijn, en kun je ze stoppen. Een item verwijderen stopt zijn links niet.
- Wat de ander eenmaal zag, haal je niet terug. Wijzig dan het wachtwoord, of blokkeer de kaart.

## Inloggen en herstellen

| Situatie | Nodig |
| --- | --- |
| Gekoppeld apparaat | Hoofdwachtwoord |
| Nieuw apparaat | E-mailadres, geheime sleutel en hoofdwachtwoord |
| Hoofdwachtwoord vergeten of geheime sleutel kwijt | E-mailadres en herstelsleutel. De geheime sleutel komt terug en de herstelsleutel wordt vernieuwd |
| Nieuwe kluis, of een oudere kluis verhuizen | Eén keer inloggen bij Even via de browser |
| Oudere kluis weggooien en opnieuw beginnen | Eén keer inloggen bij Even via de browser, daarna "Opnieuw beginnen met een lege kluis" |

Opnieuw beginnen verwijdert de oudere kluis met alles erin (`DELETE /api/vault/account`). Dat vraagt geen wachtwoord of sleutel, dus het is ook de weg voor wie beide kwijt is. Het kan alleen met een Even-sessie en alleen zolang de kluis geen eigen slot heeft: een kluis met eigen slot kan het Even-account niet verwijderen.

Het noodblad toont e-mailadres, geheime sleutel en herstelsleutel. De app toont het na aanmaken, verhuizen en herstellen, en op de pagina Instellingen.

## Starten

Voer deze commando's uit in de hoofdmap van de repository. Rust en, op macOS, de Metal-toolchain van Xcode zijn nodig.

| Commando | Resultaat |
| --- | --- |
| `pnpm dev:inloggen` | De ontwikkelversie starten, met de lokale API en webapp erbij als die nog niet draaien |
| `pnpm dev:inloggen:watch` | Hetzelfde, maar na elke opgeslagen wijziging bouwt en herstart de app vanzelf. Mislukt de build, dan blijft de draaiende app open. Na een herstart is de kluis op slot |
| `pnpm demo:inloggen [scherm]` | Als `dev:inloggen:watch`, maar met verzonnen inhoud: zonder API, webapp of wachtwoord. Zonder naam opent het eerste item; een onbekende naam toont de lijst met schermen |
| `pnpm test:inloggen` | Alle tests van de app en van `core/` draaien |
| `pnpm test:inloggen:api` | De app tegen de echte API testen, met een wegwerpdatabase (Docker of een lokale Postgres met pgvector) |
| `pnpm bundle:inloggen` | Een lokaal ondertekende Mac-app maken in `apps/vault-desktop/target/bundle/Even inloggen.app` |

De ontwikkelversie praat met de API en de webapp op deze computer (`localhost:4000` en `localhost:3007`) en dus met de dev-database uit `.env`, net als de webapp in ontwikkeling. Een echte kluis raakt ze zo niet. Alleen een releasebuild (`pnpm bundle:inloggen`) praat met de live API. Ze bewaart haar bestanden in een eigen map (`nl.jornboerema.inloggen.dev`).

Staat er een nieuwe migratie klaar, voer dan eerst `pnpm db:deploy` uit. Wil je de ontwikkelversie toch ergens anders mee laten praten:

```sh
EVEN_API_URL=https://api.example.nl EVEN_AUTH_URL=https://app.example.nl pnpm dev:inloggen
```

## Updates en releases

De geïnstalleerde app zoekt tien seconden na de start en daarna elk uur naar een nieuwe versie, downloadt die op de achtergrond en toont dan een knop om te herstarten: in de zijbalk, onder Instellingen, Over, en op het scherm van de gesloten kluis. De app herstart nooit uit zichzelf. Na de herstart is de kluis op slot.

`pnpm release` in de hoofdmap brengt de app uit als er sinds haar vorige versie iets veranderd is, en hoogt de versie in `Cargo.toml` op. `.github/workflows/release.yml` bouwt, ondertekent en notariseert haar voor beide soorten Macs:

| Release op GitHub | Inhoud |
| --- | --- |
| `inloggen-vX.Y.Z` | De bestanden van één versie |
| `inloggen-updates` | De nieuwste lijst (`latest.json`) en de installatiebestanden onder vaste namen, zoals `Even-inloggen-mac-apple-silicon.dmg` |

Een update gaat er alleen in als alles klopt (`src/updates.rs`): de lijst en de download zijn ondertekend met de updatesleutel, de handtekening noemt dezelfde versie, en de nieuwe app heeft onze Apple-handtekening. Daarna wisselen oude en nieuwe app in één stap van plaats. Mislukt er iets, dan blijft de oude app staan.

Alleen een build met de feature `official` werkt zichzelf bij, dus niet de ontwikkelversie en ook niet `pnpm bundle:inloggen`. `apps/vault-desktop/scripts/update-test.sh` oefent een update op deze Mac met een tijdelijke sleutel, zonder internet en zonder Apple.

## Volgorde bij uitrollen

De app heeft de migratie `20261219150000_vault_own_lock` en de routes `/api/vault/sign-in*` nodig. `pnpm release` houdt die volgorde aan: eerst de migratie en de API, daarna pas de app. Oudere kluizen blijven werken via een Even-sessie tot ze verhuizen.

## Opbouw

| Pad | Inhoud |
| --- | --- |
| `core/` | De cryptografie en het itemformaat, gelijk aan `packages/vault-core` |
| `src/vault.rs` | De open kluis: sleutels, items en de aanroepen naar `/api/vault` |
| `src/shell.rs` | Het venster: welk scherm bij de start, daarna de kluis |
| `src/gate.rs` | Inloggen, ontgrendelen, kluis instellen, verhuizen, herstellen en het noodblad |
| `src/link.rs` | De koppeling van dit apparaat: `device.json` en `pending.json` |
| `src/share.rs` | Een item delen met een link: de kopie versleutelen, versturen en stoppen |
| `src/browser.rs` | De weg naar de browserextensie: de helper, de socket en de aanmelding bij browsers |
| `src/menu_bar.rs` | Het icoon in de menubalk en het sluiten daarheen |
| `src/login_item.rs` | Starten samen met de Mac |
| `src/updates.rs` | Een nieuwe versie zoeken, controleren en installeren |
| `src/qr.rs` | QR-codes lezen van het scherm, uit een bestand of van het klembord |
| `src/vault_view/` | Zijbalk, kluizen, lijst, item, bewerken, generator en instellingen |
| `src/auth.rs`, `src/api.rs` | Inloggen bij Even via de browser en de HTTP-client |
| `src/fake_api.rs`, `src/real_api.rs` | Tests tegen een nep-API en tegen de echte API (`scripts/api-test.sh`) |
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

`EVEN_DEMO` kent `signin`, `browser`, `waiting`, `loading`, `failed`, `setup`, `move`, `startover`, `unlock`, `recover`, `sheet`, `forget` en `open`. Voor de open kluis kiest `EVEN_DEMO_VIEW` uit `item`, `edit`, `new`, `add`, `generator`, `bin`, `delete`, `settings`, `appearance`, `security`, `about`, `renew`, `key`, `lock`, `vault`, `name`, `share`, `shared`, `share-note` en `share-card`. `EVEN_DEMO_TOAST` (`done`, `undo`, `error` of `long`) zet er een melding bij die blijft staan. `EVEN_DEMO_UPDATE` toont een versie die klaarstaat (`0.2.0`) of een toestand (`checking`, `current`, `failed`). `EVEN_DEMO_KEY` (`new`, `settings`, `lock` of `close`) doet na het openen wat die sneltoets doet. `EVEN_BROWSER_SOCKET` laat de demokluis op die socket antwoorden op wat de extensie vraagt (`scripts/link-check.sh`). Het icoon in de menubalk staat er dan alleen met `EVEN_DEMO_MENU_BAR=1`. De demo zit alleen in de ontwikkelversie.

## Iconen en het merkteken

De iconen in `assets/hi/` komen uit Hugeicons. Voeg een naam toe aan de lijst in `scripts/icons.mjs` en voer `node apps/vault-desktop/scripts/icons.mjs` uit in de hoofdmap.

Het merkteken is de tegel van Even waarin de punt een slot is geworden: een ronde plaat met een sleutelgat. Er zijn drie tekeningen:

| Bestand | Gebruik |
| --- | --- |
| `assets/brand/inloggen.svg` | De tegel in kleur. De app toont de afbeelding `inloggen.png` ervan |
| `assets/brand/mark.svg` | Het teken zonder tegel, in één kleur (de lege staat naast de lijst) |
| `assets/brand/menubar.svg` | Hetzelfde teken voor de menubalk. De app toont `menubar.png` ervan (`rsvg-convert -w 36 -h 36`) |
| `assets/app/icon.svg` | Het app-icoon; `scripts/bundle.sh` maakt er `Inloggen.icns` van |

Na een wijziging aan de tegel:

```sh
cd apps/vault-desktop
rsvg-convert -w 192 -h 192 assets/brand/inloggen.svg -o assets/brand/inloggen.png
```

Een item krijgt in de lijst een vakje in een eigen kleur. Die kleur volgt uit de titel (`theme::tile_for`), dus hetzelfde item heeft op elk apparaat dezelfde kleur. Notities en kaarten hebben de kleur van hun soort.

## Nog niet gebouwd

- De browserextensie op Windows en Linux, en in Firefox en Safari
- Een downloadknop voor deze app op jornboerema.nl/download
- Windows en Linux (de code is er niet op getest)
- Een export uit Google Authenticator (`otpauth-migration://`) inlezen, en codes met een teller (HOTP)
- Passkeys in een frame, via verwante domeinen (related origins), met de PRF-extensie of overgezet uit een andere wachtwoordmanager
- Een kluis delen, en een kluis kiezen in de extensie
- Codevelden in een frame van een andere site invullen
- Googles losse inlogvenster (One Tap) herkennen
- Het noodblad printen, items importeren en wachtwoordgeschiedenis bewerken
- Een lijst van gekoppelde apparaten, een ander apparaat uitloggen en een nieuwe geheime sleutel maken
- Een gewijzigd e-mailadres van het Even-account volgen op een gekoppeld apparaat
