# Even vastleggen met GPUI

De officiële app gebruikt Rust en GPUI voor de editor, instellingen, geschiedenis en schermselectie. Vanaf 0.3.0 maakt de releaseworkflow de installers van deze code. De oude webinterface staat nog in de bovenliggende map.

## Starten

Voer deze commando’s uit in de hoofdmap van de repository met Rust en de platformtoolchain geïnstalleerd. Op macOS gebruikt GPUI de Metal-toolchain van Xcode.

| Commando | Resultaat |
| --- | --- |
| `pnpm dev:capture:native --demo` | Alleen de editor openen met een getekend landschap, zonder schermopname of globale sneltoetsen |
| `pnpm dev:capture:native` | Ontwikkelapp starten met menubalk, sneltoetsen en instellingen |
| `pnpm bundle:capture:native` | Een lokaal ondertekende Mac-app maken in `apps/capture-desktop/native/target/bundle/Even vastleggen Native.app` |

### Schermopname op macOS

Bij een gewone start opent `pnpm dev:capture:native` de ondertekende Mac-app via Launch Services. Sluit een nog draaiende native versie voor je een nieuwe build start. Demo’s en tests starten rechtstreeks via Cargo. De native app heeft een eigen bundel-ID en vraagt bij het starten om toegang als die ontbreekt. Dit maakt geen screenshot.

Open via het menubalkicoon **Instellingen → Toegang tot schermopname**. Kies **Open Systeeminstellingen** en zet **Even vastleggen Native** aan. Ontbreekt de app in de lijst, kies dan **Toon app in Finder** en voeg die app met **+** aan de lijst toe. Herstart de app als macOS erom vraagt.

Het bundelscript gebruikt het Apple Development-certificaat uit de sleutelhanger. Zijn er meerdere, stel dan `EVEN_CODESIGN_IDENTITY` in op de gewenste identiteit. Zonder certificaat gebruikt het script een ad-hocondertekening. macOS kan dan bij elke nieuwe build opnieuw om toegang vragen. Meer informatie staat in [Apples uitleg over code signing](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements) en [de handleiding voor schermopname](https://support.apple.com/guide/mac-help/control-access-screen-system-audio-recording-mchld6aa7d23/mac).

### Sneltoetsen

Als een andere app dezelfde sneltoets al gebruikt, blijft de actie via de menubalk beschikbaar. Kies via **Instellingen → Instellingen en sneltoetsen** een andere combinatie. De standaardcombinaties zijn ⌘⇧1 voor het hele scherm, ⌘⇧2 voor een gebied en ⌘⇧3 voor een venster. Op Windows is de combinatie Ctrl+Shift met hetzelfde cijfer. Esc of de rechtermuisknop annuleert een selectie.

In het menubalkmenu staat ook **Met timer**. Kies het hele scherm, een gebied of een venster, en de app telt eerst af. Kies daar of in Instellingen 3, 5 of 10 seconden. Klik op het aftelvenster om te stoppen. Het venster sluit voordat de opname wordt gemaakt.

Op macOS kopieert **Tekst vastleggen** de tekst uit een gekozen gebied zonder de editor te openen. De herkenning gebruikt Apples Vision-framework op het apparaat zelf. Er gaat niets over het internet. Op Windows ontbreekt deze functie nog.

Is ⌘⇧3 bezet door macOS, ga dan naar **Systeeminstellingen → Toetsenbord → Toetscombinaties → Schermafbeeldingen** of kies in Even vastleggen een andere combinatie. De app verandert geen systeemsneltoetsen.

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
| C | Bijsnijden | | |

Met C toon je de hele opname met een kader. Sleep een nieuw kader, verplaats het of sleep aan de grepen. Enter of nogmaals C past de uitsnede toe, Esc annuleert en Backspace zet het kader terug op de hele opname. Annotaties blijven op hun plek. Eén keer ongedaan maken herstelt de hele uitsnede.

Met de palet-knop naast kleur en dikte zet je een **achtergrond** om de opname: een kleurverloop met ruimte, afgeronde hoeken en een zachte schaduw. Kies een van zes verlopen en smalle, normale of brede ruimte. De editor toont precies wat je exporteert. Ook dit is één stap om ongedaan te maken.

Op macOS kopieert ⌘⇧C, of de knop links van opslaan, alle tekst in de opname. Vervaagde delen blijven onleesbaar, en een uitsnede telt mee.

Met ⌘Z en ⌘⇧Z maak je wijzigingen ongedaan en voer je ze opnieuw uit. Backspace verwijdert de selectie. ⌘C kopieert en sluit na een geslaagde export. ⌘S bewaart in het bestandsformaat uit Instellingen: PNG, JPG of WebP. PNG en WebP zijn verliesvrij. JPG is kleiner en heeft een witte achtergrond waar de opname transparant is. In het opslagvenster kun je ook een andere extensie typen. De geschiedenis bewaart altijd PNG. In de menubalk-app opent ⌘, de instellingen, waar je ook de weergave kiest. Gebruik op Windows Ctrl in plaats van ⌘.

In **Na vastleggen** kun je direct kopiëren of opslaan. Klik binnen vijf seconden op het voorbeeld om de opname alsnog te bewerken.

De geschiedenis groepeert maximaal 500 opnames op datum. Klik om een afbeelding te bewerken. Bij aanwijzen verschijnen knoppen om te kopiëren, op te slaan en te verwijderen. Nieuwe installaties bewaren pas geschiedenis als je dat aanzet. De officiële app hergebruikt de instellingen en opnames van de bestaande installatie in de configuratiemap `nl.jornboerema.vastleggen`. De ontwikkelapp gebruikt `nl.jornboerema.vastleggen.native`.

## Bijwerken

De officiële versie controleert na tien seconden en vervolgens om de zes uur de nieuwste GitHub-release. In Instellingen en het menubalkmenu kun je zelf een controle starten. Na het downloaden kies je **Herstarten voor …**. Rond openstaande opnames en bewerkingen eerst af.

De app controleert de Minisign-handtekeningen van de releaselijst en de download, inclusief versie en platform. Op macOS controleert ze bovendien het Developer ID, de bundel-ID en de versie van de nieuwe app. Vervolgens wisselt ze beide appbundels op hetzelfde volume om. Windows start de NSIS-updater met herstart. De workflows behouden de URL’s en het bestandsformaat die 0.2.x verwacht.

## Controleren

Draai vanuit deze map met een grafische sessie voor de GPUI-tests.

```sh
cargo fmt --check
cargo clippy --locked --release --all-targets -- -D warnings
cargo test --locked --release
cargo run --locked --release -- --smoke
cargo run --locked --release --features visual-test -- --smoke
```

De rooktest stuurt muis- en toetsenbordgebeurtenissen rechtstreeks naar verborgen GPUI-vensters met een synthetisch beeld. Hij controleert onder meer tekenen, tekst opnieuw bewerken, formaatgrepen, het stijlmenu, bijsnijden, de achtergrond, ongedaan maken en opnieuw uitvoeren, de weergavekeuze, de timer en het openen vanuit het voorbeeld. Met `visual-test` controleert hij ook de getekende pixels en schrijft hij de verschillende vensterweergaven naar `target/editor-*.png` en `target/settings-test.png`. Twee optionele tests gebruiken een echt bureaublad. De andere optionele tests controleren de live updatefeed en de door de releaseworkflow aangeleverde bestanden.

## Prestaties meten

- `pnpm dev:capture:native --benchmark` gebruikt zes synthetische 4K-beelden. Het maken van het testbeeld valt buiten de meting.
- `pnpm dev:capture:native --benchmark-capture` gebruikt zes echte opnames van het scherm onder de muis. De beelden blijven in het geheugen. Deze modus toont en bewaart ze niet.

De waarde `pixels` meet tot de beeldbuffer beschikbaar is. `first_draw` loopt vanaf hetzelfde startpunt tot GPUI de eerste tekenronde van het verborgen editorvenster heeft afgerond. De vertraging van de globale sneltoets, vensteractivatie en presentatie door de monitor vallen buiten de meting. De eerste ronde omvat het opstarten van de renderer. Beide tests controleren na afloop dat alle referenties naar de opnames zijn vrijgegeven.

## Distributie

De workflow controleert dat de tag en de versies van het native Cargo-pakket en het bovenliggende pakket overeenkomen. De Tauri CLI wordt hier gebruikt voor verpakking en ondertekening. Het programma zelf draait zonder webview. De Mac-app gebruikt de bestaande CoreGraphics-opnamefunctie. De lokale Mac-bundel is bedoeld voor de ontwikkelmachine. Alleen met de Cargo-feature `official` wordt de productieconfiguratie gebruikt.
