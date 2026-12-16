# Even vastleggen met GPUI

De native proefversie heeft een Rust-editor met GPUI 0.3 en draait als menubalk-app. De gepubliceerde Tauri-versie blijft beschikbaar via `pnpm dev:capture`. Beide apps gebruiken hun eigen instellingen en geschiedenis.

## Starten

Voer deze commando’s uit in de hoofdmap van de repository met Rust en de platformtoolchain geïnstalleerd. Op macOS gebruikt GPUI de Metal-toolchain van Xcode.

| Commando | Resultaat |
| --- | --- |
| `pnpm dev:capture:native --demo` | Alleen de editor openen met een getekend landschap, zonder schermopname of globale sneltoetsen |
| `pnpm dev:capture:native` | Native app starten met menubalk, sneltoetsen en instellingen |
| `pnpm bundle:capture:native` | Een lokaal ondertekende Mac-app maken in `apps/capture-desktop/native/target/bundle/Even vastleggen Native.app` |

### Schermopname op macOS

Bij een gewone start opent `pnpm dev:capture:native` de ondertekende Mac-app via Launch Services. Sluit een nog draaiende native versie voor je een nieuwe build start. Demo’s en tests starten rechtstreeks via Cargo. De native app heeft een eigen bundel-ID en vraagt bij het starten om toegang als die ontbreekt. Dit maakt geen screenshot.

Open via het menubalkicoon **Instellingen → Toegang tot schermopname**. Kies **Open Systeeminstellingen** en zet **Even vastleggen Native** aan. Ontbreekt de app in de lijst, kies dan **Toon app in Finder** en voeg die app met **+** aan de lijst toe. Herstart de app als macOS erom vraagt.

Het bundelscript gebruikt het Apple Development-certificaat uit de sleutelhanger. Zijn er meerdere, stel dan `EVEN_CODESIGN_IDENTITY` in op de gewenste identiteit. Zonder certificaat gebruikt het script een ad-hocondertekening. macOS kan dan bij elke nieuwe build opnieuw om toegang vragen. Meer informatie staat in [Apples uitleg over code signing](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements) en [de handleiding voor schermopname](https://support.apple.com/guide/mac-help/control-access-screen-system-audio-recording-mchld6aa7d23/mac).

### Sneltoetsen

Als een andere app dezelfde sneltoets al gebruikt, blijft de actie via de menubalk beschikbaar. Kies via **Instellingen → Instellingen en sneltoetsen** een andere combinatie. De standaardcombinaties zijn ⌥⇧1 voor het hele scherm, ⌥⇧2 voor een gebied en ⌥⇧3 voor een venster. Op Windows is de combinatie Ctrl+Shift met hetzelfde cijfer. Esc of de rechtermuisknop annuleert een selectie.

## Bewerken

Gebruik de knoppen bovenin of de sneltoetsen. Klik op de gekleurde stip naast de gereedschappen om kleur en lijndikte te kiezen. De keuze geldt ook voor de geselecteerde vorm. Shift zet lijnen en pijlen vast op stappen van 45 graden en maakt een vierkant of cirkel.

Met V kun je een annotatie selecteren en verplaatsen. Sleep aan een van de acht grepen om een rechthoek, ellips of vervaagd gebied te verkleinen of vergroten. Met T klik je op de plek waar je wilt typen. Shift+Enter begint een nieuwe regel. Enter of een klik buiten de tekst rondt de bewerking af. Dubbelklik met V op een tekst om hem opnieuw te bewerken. Esc annuleert de bewerking, heft de selectie op of sluit de editor.

| Toets | Gereedschap | Toets | Gereedschap |
| --- | --- | --- | --- |
| V | Selecteren en verplaatsen | P | Pen |
| A | Pijl | H | Markeerstift |
| R | Rechthoek | T | Tekst |
| O | Ovaal | N | Genummerde stap |
| L | Lijn | B | Pixeleren |

Met ⌘Z en ⌘⇧Z maak je wijzigingen ongedaan en voer je ze opnieuw uit. Backspace verwijdert de selectie. ⌘C kopieert en sluit na een geslaagde export. ⌘S bewaart een PNG. In de menubalk-app opent ⌘, de instellingen, waar je ook de weergave kiest. Gebruik op Windows Ctrl in plaats van ⌘.

In **Na vastleggen** kun je direct kopiëren of opslaan. Klik binnen vijf seconden op het voorbeeld om de opname alsnog te bewerken.

Geschiedenis staat standaard uit. Als je haar inschakelt, blijven maximaal 500 PNG’s bewaard in de map `history` onder `nl.jornboerema.vastleggen.native` in de lokale appgegevens. Via het menu open je de laatste 15 opnames of de map met alle bestanden. Op macOS staan de instellingen en deze map in `~/Library/Application Support/nl.jornboerema.vastleggen.native`.

## Controleren

Draai vanuit deze map met een grafische sessie voor de GPUI-tests.

```sh
cargo fmt --check
cargo clippy --locked --release --all-targets -- -D warnings
cargo test --locked --release
cargo run --locked --release -- --smoke
cargo run --locked --release --features visual-test -- --smoke
```

De rooktest stuurt muis- en toetsenbordgebeurtenissen rechtstreeks naar verborgen GPUI-vensters met een synthetisch beeld. Hij controleert onder meer tekenen, tekst opnieuw bewerken, formaatgrepen, het stijlmenu, ongedaan maken en opnieuw uitvoeren, de weergavekeuze en het openen vanuit het voorbeeld. Met `visual-test` controleert hij ook de getekende pixels en schrijft hij de verschillende vensterweergaven naar `target/editor-*.png` en `target/settings-test.png`. De twee genegeerde tests uit de gedeelde opnamemodule gebruiken een echt bureaublad.

## Prestaties meten

- `pnpm dev:capture:native --benchmark` gebruikt zes synthetische 4K-beelden. Het maken van het testbeeld valt buiten de meting.
- `pnpm dev:capture:native --benchmark-capture` gebruikt zes echte opnames van het scherm onder de muis. De beelden blijven in het geheugen. Deze modus toont en bewaart ze niet.

De waarde `pixels` meet tot de beeldbuffer beschikbaar is. `first_draw` loopt vanaf hetzelfde startpunt tot GPUI de eerste tekenronde van het verborgen editorvenster heeft afgerond. De vertraging van de globale sneltoets, vensteractivatie en presentatie door de monitor vallen buiten de meting. De eerste ronde omvat het opstarten van de renderer. Beide tests controleren na afloop dat alle referenties naar de opnames zijn vrijgegeven.

## Status

Op Apple Silicon zijn de releasebuild, de lokale bundel, echte schermopnames en de GPUI-tests uitgevoerd. Windows en Intel-Macs zijn nog niet getest. De lokale Mac-bundel is bedoeld voor gebruik op de ontwikkelmachine. De bestaande releaseworkflow blijft de Tauri-app bouwen.

De native versie heeft een Nederlandse interface. De editor en instellingen ondersteunen systeemweergave, licht en donker. Een geschiedenisraster, de taalkeuze, starten bij inloggen en automatische updates ontbreken nog. Op macOS gebruikt de snelle route dezelfde CoreGraphics-opnamefunctie als xcap 0.9 en leest ze de BGRA-pixels direct in. Het is een verouderde macOS-API. Een overstap naar ScreenCaptureKit blijft een aandachtspunt voor distributie.
