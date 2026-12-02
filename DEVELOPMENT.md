# Rustify – Entwicklung

Eigener Desktop-Player für Spotify, der sich wie ein Konzert anfühlen soll: Now Playing ist eine Bühne mit LED-Leinwand, Setlist, synchronen Lyrics und einer Lichtshow, die der Musik folgt. Dazu Suche, Bibliothek, Playlists, Alben und Künstlerseiten.

Die App meldet sich ganz normal bei Spotify an – ohne Developer-Konto und ohne Client-ID.

> **Stand:** Oberfläche, Datenabruf, Befehle und Installer sind fertig. Dass Spotify der App zeitweise die Wiedergabe-Lizenzen verweigert, lässt sich von der App aus nicht verhindern; sie begrenzt den Schaden und bietet die Abhilfe direkt an (siehe „Bekannte Probleme“).

## Funktionen

- **Now Playing** als Bühne, die aus der Leiste aufsteigt und sich wieder nach unten ziehen lässt: Cover oder Clip auf einer LED-Leinwand, Lyrics, Setlist, Uhr
- **Lichtshow**, die dem echten Ton folgt (Beat, Lautstärke, wie viel gerade los ist), in den Farben des Covers; „Dezent“ und „Aus“ in den Einstellungen
- Suche, Bibliothek, Playlists, Alben, Künstlerseiten, mit Zurück/Vor und Kontextmenü pro Titel
- Lange Listen laden beim Scrollen nach
- Geräteauswahl (Spotify Connect), Lautstärke, Zufall, Wiederholen
- Klick auf einen Titel der Warteschlange springt dorthin. Für Titel der laufenden Liste startet die Engine die Liste an dieser Stelle neu; für eingereihte Titel und fremde Geräte schickt sie „Weiter“ mit dem Ziel-Eintrag. Ob Spotify gefolgt ist, prüft sie am Wiedergabe-Status und meldet es sonst als Fehler
- Spielt ein anderes Gerät (Handy, Desktop-App), zeigt die App trotzdem Titel, Cover, Warteschlange und Lyrics und steuert es fern
- Titel per Kontextmenü zu Playlists und Lieblingssongs hinzufügen oder wieder entfernen; ein Häkchen zeigt, wo er schon ist. Plus-Knopf neben dem laufenden Titel für die Lieblingssongs
- Uhr mit vier Stilen, drei Größen, Sekunden und Datum (Einstellungen → Uhr)
- Mini-Player (kleines Fenster, immer im Vordergrund)
- Symbol im Infobereich mit Wiedergabe-Befehlen; auf Wunsch läuft die Musik beim Schließen weiter
- Auf Wunsch startet die App mit Windows und wartet im Infobereich (Einstellungen → App); der Player ist dann schon bereit, wenn das Fenster geöffnet wird
- Sleep-Timer, eigenes Hintergrundbild, Akzentfarbe aus dem Cover
- Tastenkürzel (Liste in den Einstellungen)

## Wie es funktioniert

Die App ist eine Tauri-2-Anwendung (Rust) mit zwei Fenstern:

- **Hauptfenster:** die eigene React-Oberfläche.
- **Engine-Fenster (unsichtbar):** Spotifys offizieller Web-Player `open.spotify.com` in Microsofts WebView2. Er übernimmt Login, Kopierschutz und Ton und wird nur zum Anmelden sichtbar.

Ein in das Engine-Fenster eingefügtes Skript beobachtet den Datenverkehr der Seite und spricht dieselben internen Schnittstellen an wie sie: den geteilten Wiedergabe-Status (inklusive Queue), die GraphQL-Abfragen für Suche und Bibliothek, die Player-Befehle und die Lyrics.

Zwischen den Fenstern vermittelt die Rust-Hülle (`src-tauri/src/hub.rs`). Die Engine meldet ihren Status und – nur wenn sich etwas geändert hat (`src/core/news.ts`) – was gerade läuft; die Hülle merkt sich beides, reicht es nummeriert an die Oberfläche weiter und gibt es einer Oberfläche, die erst später startet, auf Nachfrage sofort. Fragen und Befehle der Oberfläche gehen als `engine_call` an die Hülle: Sie vergibt die Nummer, schickt den Aufruf ans Engine-Skript, wartet auf die Antwort (20 s, beim Start 45 s) und hält Aufrufe zurück, bis die Engine zuhört. Die Befehle aus dem Infobereich nehmen denselben Weg, und der Tooltip dort nennt den laufenden Titel.

### Der Start

Bereit ist der Player, sobald Spotifys Seite im Engine-Fenster ihr Token hat, sich als Gerät gemeldet hat und den Wiedergabe-Status kennt. Das dauert einige Sekunden und liegt größtenteils bei Spotify. Die App sorgt dafür, dass nichts dazukommt:

- Das Engine-Fenster entsteht vor dem eigenen, damit Spotifys Seite so früh wie möglich lädt.
- Was die Oberfläche in dieser Zeit fragt oder befiehlt, wartet in der Engine, bis die Seite so weit ist (`sessionReady` in `src/engine/net.ts`, höchstens 20 s nach dem Laden der Seite), statt zu scheitern oder die ladende Seite woandershin zu schicken.
- Mit „Mit Windows starten“ trägt sich die App unter `HKCU\…\Run` ein (`src-tauri/src/autostart.rs`) und startet mit `--hidden` unsichtbar im Infobereich. Verlangt die Engine in dieser Zeit nach einer Anmeldung, erscheint Spotifys Fenster erst zusammen mit dem Hauptfenster.

Wie lange der Start gedauert hat, steht im Log (siehe „Diagnose“).

### Die Lichtshow

Der Ton ist kopiergeschützt und lässt sich im Engine-Fenster nicht abgreifen, und Spotifys Titel-Analysen liegen hinter der öffentlichen Web-API, die hier tabu ist. Die App hört deshalb mit, was Windows über das Standard-Ausgabegerät abspielt (WASAPI-Loopback):

1. **Mithören** (`src-tauri/loopback`, `capture.rs` und `dsp.rs`): ein eigener Thread liest den Ton, legt ihn durch eine Filterbank und misst 50-mal pro Sekunde, wie laut es ist – insgesamt und in vier Bändern. Der Ton selbst verlässt das Crate nie. Der Thread läuft nur, solange hier Musik spielt, die Lichtshow an ist und das Fenster gezeichnet wird.
2. **Deuten** (im selben Crate, `stage.rs`, auf demselben Thread) macht daraus Pegel, Beats, Drops und eine Stimmung in drei Stufen, unabhängig von der eingestellten Lautstärke. Ein Anschlag ist ein Moment, in dem der Klang wächst – im Bass, in den Tiefmitten, den Mitten oder den Höhen. Das ist nötig, weil der Kick bei hartem Techno im Bass gar nicht zu sehen ist: der Bass steht durchgehend, der Kick zeigt sich darüber. Hat die Musik ein gleichmäßiges Tempo, findet `tempo.rs` es und lässt ein Raster mitschlagen, das auch Takte übersteht, in denen einzelne Schläge untergehen; sonst zählen die Anschläge einzeln. Die Stimmung richtet sich danach, wie viel im Klang passiert, nicht nur nach gefundenen Beats. Ein Drop ist ein Anschlag, auf dem die Musik plötzlich ganz da ist: der Bass kehrt zurück, es ist deutlich lauter als alles in den Sekunden davor, oder es war gerade kurz still. Alle Schwellen stehen als Konstanten oben in `stage.rs`. Was dabei herauskommt – zwölf Zahlen: Pegel, Zähler für Beats, Pulse und Drops, Tempo, Energie, Stimmung – geht an die Oberfläche (`hearing.rs`, `src-tauri/src/audio.rs`); dort wird pro Bild nur noch das Aufblitzen des letzten Pulses ausgerechnet (`src/app/stage/signal.ts`). Die Deutung überdauert Pausen im Mithören, damit die Lautstärke eines Lieds nicht nach jeder Pause neu gelernt wird.
3. **`src/core/rig.ts`** ist das Lichtpult: welche Scheinwerfer an sind, wohin sie zeigen, in welcher Farbe. Auf jeden Beat kippen die Scheinwerfer zur Seite, auf einen Drop gehen alle an und fächern weit auf. Heller springen sie nur auf „Pulse“: das sind die Beats, die mindestens eine Drittelsekunde auseinander liegen – bis etwa 175 BPM jeder, darüber jeder zweite. Mehr als drei Helligkeitssprünge pro Sekunde gibt es nie, egal wie schnell die Musik ist; Tests halten das fest. Alles andere an der Helligkeit ändert sich langsam.
4. **`src/app/stage`** zeichnet: die Strahler als ein WebGL-Bild über der Bühne (`lights.ts`, `shader.ts`), die Leinwand aus groben LED-Pixeln (`LedWall.tsx`). Ohne WebGL oder bei zu langsamer Grafik bleibt ein stehendes Bild aus Verläufen. Wie flüssig die Strahler laufen, steht nach 20 s Show einmal im Log (`lights`, Bilder pro Sekunde und Auflösung). Was die Erkennung aus der Musik macht, steht alle 30 s dort (`show`: Tempo, Beats und Pulse pro Sekunde, Drops, Stimmung).

Kommt kein Ton an (anderes Gerät, kein Ausgabegerät, Fehler beim Mithören), läuft eine ruhige Show ohne Musik; die Wiedergabe hängt nie davon ab.

### Was die Oberfläche neu zeichnet

Der Wiedergabe-Status kommt als Kopie aus dem anderen Fenster, etwa einmal pro Sekunde, und die Position läuft dazwischen von selbst weiter. Würde beides einfach durch die ganze Oberfläche gereicht, zeichnete sie sich mehrmals pro Sekunde komplett neu. Deshalb:

- Der Zustand liegt in einem Speicher außerhalb von React (`src/app/playerStore.ts`, darunter `src/core/store.ts`). Jede Komponente holt sich mit einem Auswahl-Hook nur ihr Stück (`usePlayback`, `useTrack`, `usePlayMark`, `useIsPending` …) und wird nur neu gezeichnet, wenn sich dieses Stück ändert. Eine Auswahl gibt deshalb nie ein frisch gebautes Objekt zurück.
- Beim Annehmen eines Zustands werden unveränderte Teile durch die schon gehaltenen ersetzt (`src/core/share.ts`), damit „dasselbe Objekt“ auch „unverändert“ heißt.
- Die Position holen sich nur die Stellen, die sie zeigen (`usePositionOf`): der Regler viermal pro Sekunde, die Zeitanzeige einmal, die Lyrics beim Zeilenwechsel.
- Zeilen von Listen sind eigene, memoisierte Komponenten und bekommen nur Dinge gereicht, die gleich bleiben. Was außerhalb des Sichtbaren liegt, wird weder ausgerichtet noch gemalt (`content-visibility`); lange Kartenreihen werden abschnittsweise eingehängt.
- Wiederkehrende Arbeit, die nur das Bild betrifft, hängt an `everyVisible` (`src/app/visible.ts`): Im Infobereich oder minimiert passiert nichts. Die Bild-Schleife der Bühne (`src/app/stage/signal.ts`) läuft nur, solange etwas Sichtbares sie braucht.

### Was die App behält

Einstellungen, Bibliothek, die zuletzt geöffneten Listen und das Hintergrundbild liegen als Dateien im Datenordner der App (`src-tauri/src/store.rs`; unter Windows `%APPDATA%\local.spotifyreskin.app`). Die Oberfläche holt sie einmal, bevor sie etwas zeichnet (`src/platform/kept.ts`), und schreibt Änderungen über Befehle zurück. Im Browser-Speicher des Fensters liegt nichts mehr: Den teilt sich die Oberfläche mit Spotifys Seite, und „Sitzung zurücksetzen“ leert ihn. Was eine ältere Version dort abgelegt hat, wird beim ersten Start einmalig übernommen. Die Browser-Vorschau benutzt weiter den Browser-Speicher.

### Laden von Listen

Die Engine fragt Spotify so, wie sie es der Seite abgeschaut hat: Sie merkt sich deren letzte Anfrage je Art („Vorlage“) und wiederholt sie mit anderen Angaben. Kennt sie für eine Art noch keine Vorlage, schickt sie die Seite an die passende Adresse und nimmt deren eigene Antwort – das dauert Sekunden. Damit das selten nötig ist:

- Vorlagen überleben den Neustart (im Speicher der Engine-Seite, ohne Zugangsdaten). Eine veraltete scheitert, dann zeigt die Seite sie wie bisher neu.
- Eine Abfrage hat ein Zeitlimit und wird bei Netzwerkfehlern, 429 und 5xx bis zu zweimal wiederholt, bevor der Umweg über die Seite kommt.
- Den Umweg nimmt immer nur eine Abfrage zur Zeit, und sie nimmt nur die Antwort an, die zu ihrer Adresse passt.
- Die Oberfläche behält Antworten (`src/app/cache.ts`, `src/app/data.ts`): Was jünger als eine Minute ist, wird ohne neue Abfrage gezeigt, Älteres sofort gezeigt und nebenbei aufgefrischt. Die zuletzt geöffneten Listen bleiben über einen Neustart erhalten (siehe „Was die App behält“). Bleibt der Zeiger auf einer Playlist stehen, wird sie vorgeladen.
- Scheitert eine Abfrage, versucht die Oberfläche es zweimal still erneut; danach zeigt sie den Fehler mit „Nochmal versuchen“.
- Lange Listen kommen in Abschnitten. Gezählt wird in Spotifys Einträgen, nicht in gezeigten Titeln (`src/core/paging.ts`): Folgen und lokale Dateien werden nicht gezeigt, zählen dort aber mit.

Das ist **inoffiziell**: von Spotifys Bedingungen nicht gedeckt und kann nach Änderungen bei Spotify brechen. Gedacht für den Eigengebrauch.

## Voraussetzungen

- Windows mit WebView2 (bei Windows 11 vorhanden)
- Node.js 22+, Rust (stable, MSVC) und die Visual Studio Build Tools mit C++-Workload
- Spotify Premium

## Entwickeln

```bash
npm install
```

```bash
npm run dev
```

| Befehl | Zweck |
| --- | --- |
| `npm run dev` | App starten (baut das Engine-Skript, startet Vite und Tauri) |
| `npm run dev:ui` | Nur die Oberfläche im Browser, mit Beispieldaten statt Spotify |
| `npm run build` | Installer bauen (NSIS-Setup, siehe unten) |
| `npm run typecheck` | TypeScript prüfen |
| `npm test` | Unit-Tests (Vitest) |
| `cargo test -p rustify-loopback` | Tests des Mithörens in `src-tauri`: Filterbank, Tempo, Deutung und was die Bühne aus verschiedenen Musikarten macht; läuft auf jedem System und im CI |
| `cargo test --workspace` | Alle Rust-Tests, auch die der Hülle (Speicher, Update); braucht vorher `npm run build:ui`, weil die Hülle Oberfläche und Engine-Skript einbettet. Im CI läuft nur das Crate ohne Tauri |

Die Oberfläche im Browser kennt Schalter für Zustände, kombinierbar mit `&`: `?login`, `?idle`, `?elsewhere`, `?nolyrics`, `?blocked`, `?browse`, `?open=spotify:album:mock0` (oder `open=search`), `?settings`, `?mini`, `?chrome` (Fensterknöpfe zeigen), `?set={"clockStyle":"serif"}` (Einstellungen ausprobieren), `?track=3`, `?dj` und `?dj=talk`, `?clip=<Adresse einer MP4>`, `?update` (tut so, als gäbe es eine neuere Version), `?nojump` (Sprünge in der Warteschlange scheitern), `?many` (40 weitere Playlists in der Bibliothek; `?many=1500` nennt die Zahl), `?tracks=1000` (jede Liste ist so lang), `?slow=2000` (jede Antwort braucht so lange), `?flaky` (jede zweite Abfrage scheitert), `?offline` (alle scheitern).

**Die echte Hülle ohne Spotify:** `RUSTIFY_ENGINE_FAKE=1 npm run dev` setzt in einem Entwicklungs-Build statt Spotifys Seite einen Ersatz ins Engine-Fenster (`src/platform/fakeEngine.ts`): die Beispiel-Engine der Browser-Vorschau, die über dieselben Events spricht wie das echte Engine-Skript. Damit laufen Fenster, Befehle und Speicher der Rust-Seite vollständig durch, auch unter Linux und macOS, wo es die Wiedergabe selbst nicht gibt. Die Schalter der Vorschau wirken dort nicht, weil die Hülle keine Adresszeile hat.

Im Browser gibt es kein Mithören; dort denkt sich `src/platform/audio.ts` aus, was die Hülle sonst meldet: ein Lied, das abwechselnd ruhig und laut ist. `?energy=calm` und `?energy=loud` halten es in einem der beiden Zustände, `?energy=wall` spielt harten Techno mit 200 BPM, `?noaudio` liefert gar kein Signal. Das zeigt, wie die Lichter einem Signal folgen, nicht wie gut die Erkennung ist. Mit `RUSTIFY_ENGINE_FAKE=1` bekommt die echte Erkennung ausgedachte Messwerte.

Die Tests der Erkennung arbeiten mit echtem Ton statt ausgedachter Messwerte: `src-tauri/loopback/tests/support/synth.rs` erzeugt Musik verschiedener Art (Hardtekk, House, Breakbeat, Akkorde, Rauschen), `listen.rs` spielt sie durch dieselbe Filterbank wie in der App, und `tests/genres.rs` prüft, was die Bühne daraus macht.

Das Mithören selbst gibt es nur unter Windows. Sein Code lässt sich aber überall auf Typfehler prüfen: `cargo check -p rustify-loopback --target x86_64-pc-windows-msvc` (in `src-tauri`, mit `CARGO_TARGET_DIR` auf einen eigenen Ordner, weil der eingetragene ein Windows-Pfad ist).

## Installer

`npm run build` erzeugt `Rustify_<Version>_x64-setup.exe` unter `%LOCALAPPDATA%\rustify-build\target\release\bundle\nsis`. Das Setup installiert für den aktuellen Benutzer (keine Administratorrechte), legt einen Startmenü-Eintrag an und bringt einen Deinstaller mit. Es ist nicht signiert; Windows SmartScreen fragt deshalb beim ersten Start nach.

## Versionen und Releases

Jeder Push auf `main` baut das Setup und veröffentlicht es als neues Release. Die Versionsnummer zählt dabei von selbst hoch: einen Patch-Schritt über dem neuesten Release (`scripts/next-version.mjs`). Für eine neue Minor- oder Major-Version trägt man sie in `src-tauri/tauri.conf.json` ein; ist sie höher als das neueste Release, gilt sie. Die Nummer wird nur für den Build gesetzt und nicht zurück ins Repository geschrieben.

Ein Push auf den Branch `dev` (oder ein von Hand gestarteter Lauf auf einem anderen Branch als `main`) ergibt eine Vorabversion: die kommende stabile Nummer mit `-dev.N`, bei GitHub als Pre-release markiert. Die App bietet sie nur an, wenn in den Einstellungen unter *App → Updates* „Dev“ gewählt ist. Das stabile Release mit derselben Nummer ist neuer als alle seine Vorabversionen.

## Aufbau

| Ordner | Inhalt |
| --- | --- |
| `src/core` | Reine Logik mit Tests: Speicher für Zustand (`store.ts`, `share.ts`), Protokoll zwischen den Fenstern, Umwandlung von Spotifys Antworten, Lyrics-Zeitlogik, Farben aus dem Cover, Lichtpult (`rig.ts`), Zählung beim Nachladen (`paging.ts`), Aufbewahren von Antworten (`keep.ts`) |
| `src/engine` | Skript für Spotifys Seite: Beobachtung (`net.ts`), Abrufe und Befehle (`api.ts`), Titelangaben für fremde Geräte (`meta.ts`), Änderungen an Playlists und Lieblingssongs (`mutations.ts`), in welchen Playlists ein Titel schon ist (`membership.ts`), Diagnoselauf (`selftest.ts`) |
| `src/platform` | Verbindung der Oberfläche zur Engine, zum Mithören und zum Speicher der Hülle, plus Beispiel-Engine und Beispiel-Ton für den Browser |
| `src/app` | React-Oberfläche: Ansichten, Komponenten, Styles |
| `src/app/stage` | Die Bühne: Signal pro Frame (`signal.ts`), laufende Show (`show.ts`), Strahler, Leinwand |
| `src-tauri` | Rust-Hülle: Fenster, Einbetten des Engine-Skripts, Berechtigungen, Autostart, Speicher (`store.rs`), Vermittlung zwischen den Fenstern (`hub.rs`) |
| `src-tauri/loopback` | Eigenes Crate ohne Abhängigkeit von Tauri: Mithören des Ausgabegeräts, Filterbank, Deutung des Tons (Beats, Tempo, Drops, Stimmung) |
| `reference/spike` | Testskripte aus der Machbarkeitsprüfung |

Der Build-Ordner von Rust liegt bewusst außerhalb des Projekts (`src-tauri/.cargo/config.toml`), damit Nextcloud nicht mehrere GB synchronisiert.

## Diagnose

`RUSTIFY_SELFTEST=1` lässt die Engine nach dem Start einen Prüflauf gegen den echten Player fahren (Starten mitten in einem Album, Weiter, Sprung in der Warteschlange zu einem Album-Titel und zu einem eingereihten Titel). `RUSTIFY_PROBE=1` startet nichts, sondern schreibt 15 s nach dem Start einmal auf, wie der Wiedergabe-Status gerade aussieht (nur Feldnamen und Statuscodes). Jeder Start schreibt seine Zeiten ins Log, in Millisekunden seit Programmstart: `[start] engine window` und `[start] main window` (wann die Fenster standen) und einmal `startup` mit den Etappen der Seite – `script` (Skript läuft), `token`, `listHeaders` und `playerHeaders` (die Seite hat ihre ersten angemeldeten Anfragen gestellt), `device`, `state` und `ready`. `RUSTIFY_ENGINE_URL=/queue` lässt die Engine auf einer anderen Seite des Web-Players starten als der Startseite, um zu vergleichen, welche schneller bereit ist; `page` in der `startup`-Zeile nennt die Seite.

Ergebnisse und Fehler der Engine stehen in `%LOCALAPPDATA%\local.spotifyreskin.app\logs\engine.log` (ohne Token). Dort meldet sich auch das Mithören für die Lichtshow, mit `[audio]` am Zeilenanfang: Format des Ausgabegeräts, Gerätewechsel, Fehler.

## Bekannte Probleme

- **Lizenz-Sperre:** Spotify verweigert der Sitzung der App zeitweise alle Wiedergabe-Lizenzen; Titel werden dann nach wenigen Sekunden übersprungen. Sehr wahrscheinlich auslösend: Aufrufe von Spotifys öffentlicher Web-API mit dieser Sitzung (deshalb ist sie im Code tabu). Vermutlich auslösend: sehr schnelle Titelwechsel. Was die App dagegen tut:
  - Titelstarts werden gedrosselt (höchstens einer alle 1,2 s, von mehreren Klicks zählt der letzte), schnelles Weiterschalten ebenso.
  - Nach zwei verweigerten Lizenzen in Folge pausiert die Engine, statt Titel um Titel zu überspringen, und die Oberfläche bietet „Neu anmelden“ an. Das verwirft die Sitzung (Cookies, Speicher, Gerätekennung); eine frische Sitzung hat die Sperre bisher jedes Mal aufgehoben.
  - Spulen und Weiterschalten laufen über die Wege, die Spotifys Seite selbst benutzt (ihre Knöpfe und Medientasten-Handler).
- Das Update (`src-tauri/src/update.rs`) lädt das Setup des neuesten GitHub-Releases und startet es still. Das Setup ist nicht signiert und wird nur über HTTPS und seine Größe geprüft.
- **Lichtshow:** Abgestimmt ist die Erkennung auf selbst erzeugten Ton, nicht auf echte Titel. Bekannt schwierig: Ist der Kick sehr weich und liegen laute Hi-Hats dazwischen, kann das Raster auf den Offbeat einrasten; ist er weich *und* von einem lauten Lead überdeckt, wird kein Tempo gefunden. Sie folgt allem, was der PC ausgibt, nicht nur der Musik aus der App. Über Bluetooth sind die Lichter dem Ton rund 0,2 s voraus, weil das Mithören vor dem Funkweg ansetzt. Die Schwellen oben in `src-tauri/loopback/src/stage.rs` sind Startwerte und an echter Musik noch abzustimmen.
- Nur Windows: auf macOS und Linux bringt die System-Webview den nötigen Kopierschutz nicht mit.
