# Rustify – Entwicklung

Eigener Desktop-Player für Spotify, der sich wie ein Konzert anfühlen soll: Now Playing ist eine Bühne mit LED-Leinwand, Setlist, synchronen Lyrics und Uhr. Dazu Suche, Bibliothek, Playlists, Alben und Künstlerseiten.

Die App meldet sich ganz normal bei Spotify an – ohne Developer-Konto und ohne eigene Client-ID.

> **Stand:** Oberfläche, Hülle und Installer sind fertig. Die eigene Engine in Rust ist neu, der Standard und **noch nicht gegen Spotify selbst erprobt**: Geprüft ist sie nur mit Tests, die ohne Konto auskommen. Der bisherige Weg über Spotifys Web-Player bleibt deshalb wählbar. Dass Spotify dem Web-Player der App zeitweise die Wiedergabe-Lizenzen verweigert, lässt sich von der App aus nicht verhindern; sie begrenzt den Schaden und bietet die Abhilfe direkt an (siehe „Bekannte Probleme“).

## Funktionen

- **Now Playing** als Bühne, die aus der Leiste aufsteigt und sich wieder nach unten ziehen lässt: Cover oder Clip auf einer LED-Leinwand, Lyrics, Setlist, Uhr
- **Spotlight** (Standard, Einstellungen → Now Playing → Ansicht; `src/app/stage/Spotlight.tsx`, `spotlight.css`): Cover oder Clip füllt das Fenster, hohe Uhr (Bahnschrift, gestreckt) in der Akzentfarbe, die gesungene Zeile groß in der Mitte – vor der ersten Zeile und mit dem Lyrics-Knopf in der Titelleiste ausgeschaltet ein Cover-Karussell (zuletzt gelaufen, aktuell, als Nächstes; ein Klick springt hin) – und die Warteschlange auf einer Glaskarte
- Suche, Bibliothek, Playlists, Alben, Künstlerseiten, mit Zurück/Vor und Kontextmenü pro Titel
- Lange Listen laden beim Scrollen nach
- Geräteauswahl (Spotify Connect), Lautstärke, Zufall, Wiederholen
- Klick auf einen Titel der Warteschlange springt dorthin. Für Titel der laufenden Liste startet die Engine die Liste an dieser Stelle neu; für eingereihte Titel und fremde Geräte schickt sie „Weiter“ mit dem Ziel-Eintrag. Ob Spotify gefolgt ist, prüft sie am Wiedergabe-Status und meldet es sonst als Fehler
- Warteschlange per Ziehen umsortieren (Seitenleiste „Warteschlange“ und Setlist auf der Bühne); Titel aus jeder Liste lassen sich in die Warteschlange in der Seitenleiste ziehen, an die Stelle, an der man sie loslässt. Die neue Reihenfolge steht sofort da; die Engine schickt Spotify die ganze Liste in neuer Reihenfolge (`set_queue` mit der `queue_revision`, wie Spotifys eigene Apps) und prüft am Wiedergabe-Status, ob sie übernommen wurde. Ein hineingezogener Titel wird erst eingereiht und dann an seinen Platz geschoben. Gezogen wird mit Pointer-Events (`src/app/queueDrag.ts`), weil die Hülle unter Windows das Drag & Drop des Browsers für Dateien abfängt
- Auf der Künstlerseite spielt ein Klick auf einen beliebten Titel den Künstler ab diesem Titel, die Liste läuft also weiter
- Auf der Künstlerseite zeigt „Lieblingssongs“, welche Songs des Künstlers man geliked hat (aufklappbar). Spotify kann gelikte Songs nicht nach Künstler abfragen; die App lädt dafür die Lieblingssongs nacheinander ganz (`src/app/likedSongs.ts`, in denselben Speicher wie die Liste „Lieblingssongs“) und filtert sie. Abgespielt wird über Spotifys Kontext „Lieblingssongs dieses Künstlers“ (`spotify:user:<Name>:collection:artist:<Id>`); startet der nicht, spielen die Lieblingssongs ab dem Titel. **Ungetestet gegen Spotify**
- Spielt ein anderes Gerät (Handy, Desktop-App), zeigt die App trotzdem Titel, Cover, Warteschlange und Lyrics und steuert es fern
- Titel per Kontextmenü zu Playlists und Lieblingssongs hinzufügen oder wieder entfernen; ein Häkchen zeigt, wo er schon ist. Plus-Knopf neben dem laufenden Titel für die Lieblingssongs
- Uhr mit vier Stilen, drei Größen, Sekunden und Datum (Einstellungen → Now Playing)
- Mini-Player (kleines Fenster, immer im Vordergrund)
- Symbol im Infobereich mit Wiedergabe-Befehlen; auf Wunsch läuft die Musik beim Schließen weiter
- Auf Wunsch startet die App mit Windows und wartet im Infobereich (Einstellungen → Allgemein); der Player ist dann schon bereit, wenn das Fenster geöffnet wird
- Sleep-Timer, eigenes Hintergrundbild, Akzentfarbe aus dem Cover
- Tastenkürzel (Liste in den Einstellungen)

## Wie es funktioniert

Die App ist eine Tauri-2-Anwendung. Sie besteht aus drei Teilen:

- **Hülle** (`src-tauri/src`, Rust): Fenster, Infobereich, Speicher, Updates und die Vermittlung zwischen den beiden anderen.
- **Oberfläche** (`src/app`): eine React-Oberfläche, die von der Webview des Systems gezeichnet wird (unter Windows WebView2). Das gilt mit jeder Engine; in Rust ist alles, was darunter liegt.
- **Engine:** spricht mit Spotify, macht den Ton und führt Befehle aus. Davon gibt es zwei, die dasselbe Protokoll sprechen (`src/core/protocol.ts`, in Rust `src-tauri/engine/src/protocol.rs`). Die Oberfläche merkt nur an `status.native`, welche läuft, und braucht das allein für Anmeldung und Abmeldung.

Welche Engine startet, steht in den Einstellungen (`engine: 'native' | 'web'`, Standard `native`; Einstellungen → Konto). Die Hülle liest das beim Start (`src-tauri/src/native.rs`), ein Wechsel startet die App deshalb neu (`app_restart`) – erst wenn die Einstellung auf der Platte ist (`saveNow` in `src/platform/kept.ts`). `RUSTIFY_ENGINE=web` oder `RUSTIFY_ENGINE=native` entscheidet für einen Lauf, egal was eingestellt ist.

### Die eigene Engine (Standard)

Eine eigene Crate (`src-tauri/engine`), die nichts von Tauri weiß: Die Hülle gibt ihr einen `Listener` für Neuigkeiten und reicht ihr die Aufrufe der Oberfläche beim Namen. Es gibt kein zweites Fenster und keine Webseite. Grundlage ist [librespot](https://github.com/librespot-org/librespot) (MIT-Lizenz), das sich bei Spotify als Connect-Gerät anmeldet, die Titel lädt, entschlüsselt und ausgibt; geänderte Teile davon liegen in `src-tauri/vendor`.

- `playback`: Anmeldung, Verbindung, Ton und alles, was das Laufende ändert – hier oder auf einem anderen Gerät.
- `catalog`: alles Übrige, also Suche, Bibliothek, Listen, Lyrics, Lieblingssongs, Playlists, Jams.

Die Anmeldung läuft im Browser des Benutzers: `engine_visible(true)` öffnet sie, und nur auf Knopfdruck. Was nicht klappt, steht in `status.problem`; die Oberfläche zeigt es im Anmeldebildschirm und, solange jemand angemeldet ist, aber keine Verbindung steht, als kleine Meldung über der Leiste. librespot verlangt **Spotify Premium**.

#### Wenn Spotify den Ton nicht herausgibt

Für neuere Konten gibt Spotify die Schlüssel zur Musik nicht mehr über den Weg heraus, den librespot kennt (`audio key error`, siehe den Hinweis in [librespots README](https://github.com/librespot-org/librespot#readme)). Das ist Spotifys Kopierschutz und wird nicht umgangen: Den Ton macht dann Spotifys eigener Player.

- Nach zwei verweigerten Schlüsseln hält die Engine an (`Halt::Refused`) und meldet `status.blocked`. Die Vermittlung (`hub.rs`) öffnet daraufhin das Engine-Fenster mit dem Web-Player (`player.rs`) und gibt ihm den letzten Abspielwunsch.
- Ab da gehen alle Befehle zur Wiedergabe und die Jams (`OF_PLAYER` in `hub.rs`) an den Player, und von ihm kommt, was gerade läuft. Alles andere beantwortet weiter die eigene Engine. Die Oberfläche sieht einen einzigen Status; `status.sound` sagt, wie es um den Player steht.
- Die eigene Engine ist dann kein Connect-Gerät mehr, auf dem man abspielen kann (`Engine::silence`).
- Gemerkt wird das in `sound.json`, damit der Player beim nächsten Start gleich mitkommt. Beim Abmelden wird es vergessen.

**Wenig erprobt:** Connect und manche der inoffiziellen Abfragen sind mit Spotify selbst noch kaum gelaufen. Was unten über Lizenz-Sperre, Start und „Vorlagen“ steht, betrifft nur den Web-Player.

### Der Web-Player als Engine

Der bisherige Weg, für den Fall, dass die eigene Engine nicht funktioniert. Die App hat dann ein zweites Fenster:

- **Engine-Fenster (unsichtbar):** Spotifys offizieller Web-Player `open.spotify.com` in Microsofts WebView2. Er übernimmt Login, Kopierschutz und Ton und wird nur zum Anmelden sichtbar.

Ein in das Engine-Fenster eingefügtes Skript beobachtet den Datenverkehr der Seite und spricht dieselben internen Schnittstellen an wie sie: den geteilten Wiedergabe-Status (inklusive Queue), die GraphQL-Abfragen für Suche und Bibliothek, die Player-Befehle und die Lyrics.

### Die Vermittlung

Zwischen Oberfläche und Engine vermittelt die Rust-Hülle (`src-tauri/src/hub.rs`). Die Engine meldet ihren Status und – nur wenn sich etwas geändert hat (`src/core/news.ts`) – was gerade läuft; die Hülle merkt sich beides, reicht es nummeriert an die Oberfläche weiter und gibt es einer Oberfläche, die erst später startet, auf Nachfrage sofort. Fragen und Befehle der Oberfläche gehen als `engine_call` an die Hülle: Sie vergibt die Nummer, schickt den Aufruf an die Engine, wartet auf die Antwort (20 s, beim Start 45 s) und hält Aufrufe zurück, bis die Engine zuhört. Was länger als 45 s liegen blieb, wird nicht mehr ausgeführt. Die Befehle aus dem Infobereich nehmen denselben Weg, und der Tooltip dort nennt den laufenden Titel.

### Der Start

Mit dem Web-Player: Bereit ist der Player, sobald Spotifys Seite im Engine-Fenster ihr Token hat, sich als Gerät gemeldet hat und den Wiedergabe-Status kennt. Das dauert einige Sekunden und liegt größtenteils bei Spotify. Die App sorgt dafür, dass nichts dazukommt:

- Das Engine-Fenster entsteht vor dem eigenen, damit Spotifys Seite so früh wie möglich lädt.
- Was die Oberfläche in dieser Zeit fragt oder befiehlt, wartet in der Engine, bis die Seite so weit ist (`sessionReady` in `src/engine/net.ts`, höchstens 20 s nach dem Laden der Seite), statt zu scheitern oder die ladende Seite woandershin zu schicken.
- Die Oberfläche merkt sich, was lief (`src/core/remember.ts`, in `player.json` im Datenordner), und zeigt es beim nächsten Start sofort, pausiert an der alten Stelle – nur für jemanden, der beim letzten Mal angemeldet war. Sobald Spotify meldet, was wirklich läuft, gilt das. Ein Befehl in der Zwischenzeit wartet in der Engine, bis der Player seinen Status kennt; „Play“ zeigt solange einen Wartekreis.
- Mit „Mit Windows starten“ trägt sich die App unter `HKCU\…\Run` ein (`src-tauri/src/autostart.rs`) und startet mit `--hidden` unsichtbar im Infobereich. Verlangt die Engine in dieser Zeit nach einer Anmeldung, erscheint Spotifys Fenster erst zusammen mit dem Hauptfenster.

Wie lange der Start gedauert hat, steht im Log (siehe „Diagnose“).

### Was die Oberfläche neu zeichnet

Der Wiedergabe-Status kommt als Kopie aus dem anderen Fenster, etwa einmal pro Sekunde, und die Position läuft dazwischen von selbst weiter. Würde beides einfach durch die ganze Oberfläche gereicht, zeichnete sie sich mehrmals pro Sekunde komplett neu. Deshalb:

- Der Zustand liegt in einem Speicher außerhalb von React (`src/app/playerStore.ts`, darunter `src/core/store.ts`). Jede Komponente holt sich mit einem Auswahl-Hook nur ihr Stück (`usePlayback`, `useTrack`, `usePlayMark`, `useIsPending` …) und wird nur neu gezeichnet, wenn sich dieses Stück ändert. Eine Auswahl gibt deshalb nie ein frisch gebautes Objekt zurück.
- Beim Annehmen eines Zustands werden unveränderte Teile durch die schon gehaltenen ersetzt (`src/core/share.ts`), damit „dasselbe Objekt“ auch „unverändert“ heißt.
- Die Position holen sich nur die Stellen, die sie zeigen (`usePositionOf`): der Regler viermal pro Sekunde, die Zeitanzeige einmal, die Lyrics beim Zeilenwechsel.
- Zeilen von Listen sind eigene, memoisierte Komponenten und bekommen nur Dinge gereicht, die gleich bleiben. Was außerhalb des Sichtbaren liegt, wird weder ausgerichtet noch gemalt (`content-visibility`); lange Kartenreihen werden abschnittsweise eingehängt.
- Wiederkehrende Arbeit, die nur das Bild betrifft, hängt an `everyVisible` (`src/app/visible.ts`): Im Infobereich oder minimiert passiert nichts.

### Jams

Spotifys Web-Player kennt keine Jams, die Engine kann sich hier also nichts von der Seite abschauen. Sie spricht die Schnittstelle an, die Spotifys Desktop-App dafür benutzt (`src/engine/jam.ts`, `social-connect` auf `spclient.wg.spotify.com`, mit den Headern der Seite): Jam abfragen (`v2/sessions/current`, 404 heißt „keiner“), starten (`v2/sessions/current_or_new`), beitreten (`v2/sessions/join/<Token>`), verlassen oder als Gastgeber beenden (`v3/sessions/<Id>/leave` bzw. `DELETE v3/sessions/<Id>`). Was Spotify antwortet, deutet `src/core/jam.ts`; dort wird auch eine eingefügte Einladung gelesen.

**Das ist nicht gegen Spotify erprobt.** Die Adressen und Feldnamen stammen aus Community-Projekten, die dasselbe in der Desktop-App tun; ob Spotify sie einer Web-Player-Sitzung erlaubt, ob das Gerät der App dabei mitspielt und ob solche Aufrufe die Lizenz-Sperre (siehe „Bekannte Probleme“) begünstigen, ist offen. Deshalb passiert nichts davon von selbst außer einer einzigen Abfrage nach dem Start; alles Weitere erst auf Knopfdruck. Abgelehnte oder unverstandene Antworten stehen mit `jam:` am Anfang im Log – nur Status und Feldnamen.

Jede Jam-Anfrage nennt die Push-Verbindung der Seite (`spotify-connection-id`, abgelesen an Spotifys Websocket bzw. an der Geräte-Anmeldung der Seite): Nur an das Gerät hinter dieser Verbindung liefert Spotify den Jam aus. Gestartet wird mit `activate=true`, sonst erscheint der Jam nicht auf den Geräten der anderen.

**Mitspielen als Gast** (`src/engine/jamFollow.ts`): Die Wiedergabe des Gastgebers kommt nicht als geteilter Status, sondern als Connect-„transfer“ von einem virtuellen Gerät `social-connect-…`; dessen `data` ist ein `TransferState` (Protobuf, gelesen in `src/core/transfer.ts`: Titel, Liste, Position, Pause). Pausen, Spulen und Sprünge kommen danach als gewöhnliche Befehle von demselben Gerät. Spotifys Web-Player kennt keine Jams und folgt dem nicht verlässlich. Die Engine hört deshalb mit (`onPushed` in `net.ts`) und prüft 2,5 s nach jedem solchen Befehl, ob das eigene Gerät tut, was der Gastgeber tut. Wenn nicht, startet sie den Titel des Gastgebers selbst an dessen Stelle (`seek_to`, bei Pause `initially_paused`), pausiert, setzt fort oder spult (ab 3 s Abstand). Einen Titel startet sie dafür höchstens alle 4 s. Was gepusht wird, wenn sich am Jam etwas ändert (`social-connect/v2/session_update`), hält den Jam der Engine aktuell; `YOU_LEFT`, `YOU_WERE_KICKED` und `SESSION_DELETED` beenden das Mitspielen. Im Log: `jam: command`, `jam: start host track`, `jam: seek to host`, `jam: update`.

Einladungen kommen meist als Kurzlink (`spotify.link/…`). Wohin der führt, findet die Hülle heraus (`src-tauri/src/links.rs`): eine gewöhnliche Anfrage ohne die Spotify-Sitzung, nur an Spotifys eigene Kurzlink-Adressen.

Wer im Jam ist, wird alle fünf Sekunden nachgefragt, solange einer läuft und das Fenster gezeichnet wird.

### Was die App behält

Einstellungen, Bibliothek, die zuletzt geöffneten Listen, der zuletzt gespielte Titel samt Warteschlange und das Hintergrundbild liegen als Dateien im Datenordner der App (`src-tauri/src/store.rs`; unter Windows `%APPDATA%\local.spotifyreskin.app`). Die Oberfläche holt sie einmal, bevor sie etwas zeichnet (`src/platform/kept.ts`), und schreibt Änderungen über Befehle zurück, eine nach der anderen: Die Hülle bearbeitet mehrere Befehle gleichzeitig, und der ältere Stand könnte sonst den neueren überschreiben. Im Browser-Speicher des Fensters liegt nichts mehr: Den teilt sich die Oberfläche mit Spotifys Seite, und „Sitzung zurücksetzen“ leert ihn. Was eine ältere Version dort abgelegt hat, wird beim ersten Start einmalig übernommen. Die Browser-Vorschau benutzt weiter den Browser-Speicher.

### Glasflächen

Die großen Flächen (Sidebar, Ansicht, Leiste rechts) liegen nur über dem Hintergrund, und der ist das schon bis zur Unkenntlichkeit weichgezeichnete Cover. Sie zeichnen ihn deshalb nicht noch einmal weich (`.material-still` in `styles.css`): Das wäre das Teuerste, was das Fenster zeichnet, und nicht zu sehen. Nur über einem eigenen Hintergrundbild (`data-bg="image"` am Wurzelelement, gesetzt in `components/Background.tsx`) bekommen sie die Unschärfe. Der Player, Menüs, Einstellungen und Meldungen liegen über Inhalt und behalten sie immer.

Weichgezeichnete Cover (Hintergrund des Fensters, Spotlight) sind kein CSS-`filter`, sondern werden einmal klein in ein Canvas gezeichnet und gestreckt (`components/SoftImage.tsx`). Ein `filter: blur()` über das ganze Fenster rechnet die GPU bei jedem Bild neu, in dem sich darüber etwas bewegt – in Spotlight wäre das mit dem langsamen Schwenk des Covers 60-mal pro Sekunde. In Spotlight frosten Warteschlange und Leiste deshalb auch nur über einem Clip, und ganz aufgestiegen verdeckt Spotlight das Fenster, das dahinter dann gar nicht gezeichnet wird.

### Laden von Listen

Mit dem Web-Player fragt die Engine Spotify so, wie sie es der Seite abgeschaut hat: Sie merkt sich deren letzte Anfrage je Art („Vorlage“) und wiederholt sie mit anderen Angaben. Kennt sie für eine Art noch keine Vorlage, schickt sie die Seite an die passende Adresse und nimmt deren eigene Antwort – das dauert Sekunden. Damit das selten nötig ist:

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
| `npm run functest` | Funktionstest: baut die Oberfläche und bedient sie in einem echten Browser mit der Beispiel-Engine – Wiedergabe, Suche, Listen, Warteschlange, Menüs, Einstellungen, Jam, Anmeldung, Fehlerfälle, Tastenkürzel (`scripts/functest.mjs`, rund 30 Sekunden). Einzelne Prüfungen: `node scripts/functest.mjs queue search`. Braucht Playwright mit Chromium; das ist keine Abhängigkeit des Projekts und läuft nicht im CI |
| `cargo test --workspace` | Rust-Tests der Hülle (Speicher, Vermittlung, Kurzlinks, Update) und der eigenen Engine, in `src-tauri`; braucht vorher `npm run build:ui`, weil die Hülle Oberfläche und Engine-Skript einbettet |
| `cargo test -p rustify-engine -- --ignored todays_web_player` | Prüft ohne Konto, ob die Engine in Spotifys heutigem Web-Player noch alle Abfragen findet; hilft, wenn Suche oder Bibliothek plötzlich leer bleiben |

Die Oberfläche im Browser kennt Schalter für Zustände, kombinierbar mit `&`: `?native` (tut so, als liefe die eigene Engine; ohne den Schalter der Web-Player), `?login` (abgemeldet; mit `?native&login` klappt die Anmeldung nach ein paar Sekunden), `?nologin` (die Anmeldung lässt sich nicht öffnen), `?waiting` (niemand weiß, ob jemand angemeldet ist), `?problem` oder `?problem=<Text>` (keine Verbindung, mit diesem Grund), `?idle`, `?elsewhere`, `?nolyrics`, `?blocked`, `?browse`, `?open=spotify:album:mock0` (oder `open=search`), `?settings` (auch mit Tab: `?settings=look`, `stage`, `app`, `account`, `keys`), `?mini`, `?chrome` (Fensterknöpfe zeigen), `?set={"clockStyle":"serif"}` (Einstellungen ausprobieren), `?track=3`, `?dj` und `?dj=talk`, `?clip=<Adresse einer MP4>`, `?update` (tut so, als gäbe es eine neuere Version), `?jam` (in einem eigenen Jam, `?jam=guest` in einem fremden; weitere Leute kommen nach und nach dazu), `?jampanel` (Jam-Fenster offen), `?nojump` (Sprünge in der Warteschlange scheitern), `?many` (40 weitere Playlists in der Bibliothek; `?many=1500` nennt die Zahl), `?tracks=1000` (jede Liste ist so lang), `?slow=2000` (jede Antwort braucht so lange), `?flaky` (jede zweite Abfrage scheitert), `?offline` (alle scheitern), `?lag=500` (Befehle wirken erst nach so vielen Millisekunden), `?refuse` (Befehle scheitern).

**Die echte Hülle ohne Spotify:** `RUSTIFY_ENGINE_FAKE=1 npm run dev` setzt in einem Entwicklungs-Build statt Spotifys Seite einen Ersatz ins Engine-Fenster (`src/platform/fakeEngine.ts`): die Beispiel-Engine der Browser-Vorschau, die über dieselben Events spricht wie das echte Engine-Skript. Damit laufen Fenster, Befehle und Speicher der Rust-Seite vollständig durch, auch unter Linux und macOS, wo es die Wiedergabe selbst nicht gibt. Mit `RUSTIFY_ENGINE_FAKE=sound` macht der Ersatz nur den Ton, neben der eigenen Engine. Die Schalter der Vorschau wirken dort nicht, weil die Hülle keine Adresszeile hat.

## Installer

`npm run build` erzeugt `Rustify_<Version>_x64-setup.exe` unter `%LOCALAPPDATA%\rustify-build\target\release\bundle\nsis`. Das Setup installiert für den aktuellen Benutzer (keine Administratorrechte), legt einen Startmenü-Eintrag an und bringt einen Deinstaller mit. Es ist nicht signiert; Windows SmartScreen fragt deshalb beim ersten Start nach.

## Versionen und Releases

Jeder Push auf `main` baut das Setup und veröffentlicht es als neues Release. Die Versionsnummer zählt dabei von selbst hoch: einen Patch-Schritt über dem neuesten Release (`scripts/next-version.mjs`). Für eine neue Minor- oder Major-Version trägt man sie in `src-tauri/tauri.conf.json` ein; ist sie höher als das neueste Release, gilt sie. Die Nummer wird nur für den Build gesetzt und nicht zurück ins Repository geschrieben.

Ein Push auf den Branch `dev` (oder ein von Hand gestarteter Lauf auf einem anderen Branch als `main`) ergibt eine Vorabversion: die kommende stabile Nummer mit `-dev.N`, bei GitHub als Pre-release markiert. Die App bietet sie nur an, wenn in den Einstellungen unter *Allgemein → Updates* „Dev“ gewählt ist. Das stabile Release mit derselben Nummer ist neuer als alle seine Vorabversionen.

## Aufbau

| Ordner | Inhalt |
| --- | --- |
| `src/core` | Reine Logik mit Tests: Speicher für Zustand (`store.ts`, `share.ts`), Protokoll zwischen den Fenstern, Umwandlung von Spotifys Antworten, Lyrics-Zeitlogik, Farben aus dem Cover, Zählung beim Nachladen (`paging.ts`), Aufbewahren von Antworten (`keep.ts`) |
| `src/engine` | Skript für Spotifys Seite, nur für den Web-Player: Beobachtung (`net.ts`), Abrufe und Befehle (`api.ts`), Jams (`jam.ts`), Titelangaben für fremde Geräte (`meta.ts`), Änderungen an Playlists und Lieblingssongs (`mutations.ts`), in welchen Playlists ein Titel schon ist (`membership.ts`), Diagnoselauf (`selftest.ts`) |
| `src/platform` | Verbindung der Oberfläche zur Engine und zum Speicher der Hülle, plus Beispiel-Engine für den Browser |
| `src/app` | React-Oberfläche: Ansichten, Komponenten, Styles. Aufteilung des Fensters: links die Sidebar mit Suchfeld und Bibliothek samt Auswahl ihrer Teile, daneben die Ansicht in einer eigenen Fläche, darüber schwebend der runde Player, unter dem der Inhalt durchläuft (`App.tsx`, `components/TransportBar.tsx`); was Sidebar und Ansichten teilen, steht in `browse.ts` |
| `src/app/stage` | Die Bühne von Now Playing: Leinwand aus groben LED-Pixeln (`LedWall.tsx`), Styles |
| `src-tauri/src` | Rust-Hülle: Fenster, Einbetten des Engine-Skripts, Autostart, Speicher (`store.rs`), Vermittlung zwischen Oberfläche und Engine (`hub.rs`), Anschluss der eigenen Engine (`native.rs`), Fenster mit dem Web-Player (`player.rs`), Auflösen von Kurzlinks (`links.rs`) |
| `src-tauri/engine` | Die eigene Engine: Wiedergabe (`playback`), Abrufe und Änderungen (`catalog`), Zugang zu Spotifys Schnittstellen (`web.rs`), Protokoll (`protocol.rs`) |
| `src-tauri/vendor` | Geänderte Kopien von Teilen von librespot |
| `scripts` | Nächste Versionsnummer (`next-version.mjs`), Funktionstest (`functest.mjs`) |
| `reference/spike` | Testskripte aus der Machbarkeitsprüfung |

Der Build-Ordner von Rust liegt bewusst außerhalb des Projekts (`src-tauri/.cargo/config.toml`), damit Nextcloud nicht mehrere GB synchronisiert.

## Diagnose

Mit dem Web-Player: `RUSTIFY_SELFTEST=1` lässt die Engine nach dem Start einen Prüflauf gegen den echten Player fahren (Starten mitten in einem Album, Weiter, Sprung in der Warteschlange zu einem Album-Titel und zu einem eingereihten Titel). `RUSTIFY_PROBE=1` startet nichts, sondern schreibt 15 s nach dem Start einmal auf, wie der Wiedergabe-Status gerade aussieht (nur Feldnamen und Statuscodes). In einer zweiten Zeile (`probe social`) steht, was Spotifys Skripte über Nachrichten und Freunde verraten: Namen passender GraphQL-Abfragen, Pfade passender Dienste, und ob der Freunde-Dienst dieser Sitzung antwortet (Statuscode, Anzahl, Feldnamen – keine Namen, keine Inhalte). Das ist die Vorarbeit für Chats: Spotifys Nachrichten gibt es bisher nur in den Handy-Apps, der Web-Player zeigt sie nicht. Jeder Start schreibt seine Zeiten ins Log, in Millisekunden seit Programmstart: `[start] engine window` und `[start] main window` (wann die Fenster standen) und einmal `startup` mit den Etappen der Seite – `script` (Skript läuft), `token`, `listHeaders` und `playerHeaders` (die Seite hat ihre ersten angemeldeten Anfragen gestellt), `device`, `state` und `ready`. `RUSTIFY_ENGINE_URL=/queue` lässt die Engine auf einer anderen Seite des Web-Players starten als der Startseite, um zu vergleichen, welche schneller bereit ist; `page` in der `startup`-Zeile nennt die Seite.

Ergebnisse und Fehler der Engine stehen in `%LOCALAPPDATA%\local.spotifyreskin.app\logs\engine.log` (ohne Token).

## Bekannte Probleme

- **Die eigene Engine ist ungetestet gegen Spotify** (siehe oben). Ausweg für Benutzer: im Anmeldebildschirm oder in den Einstellungen auf den Web-Player wechseln.
- **Jams sind ungetestet** (siehe „Jams“ oben): Starten, Beitreten und Verlassen können an Spotify scheitern; die App zeigt dann Spotifys Antwort und schreibt sie ins Log.
- **Lizenz-Sperre (nur Web-Player):** Spotify verweigert der Sitzung der App zeitweise alle Wiedergabe-Lizenzen; Titel werden dann nach wenigen Sekunden übersprungen. Sehr wahrscheinlich auslösend: Aufrufe von Spotifys öffentlicher Web-API mit dieser Sitzung (deshalb ist sie im Code tabu). Vermutlich auslösend: sehr schnelle Titelwechsel. Was die App dagegen tut:
  - Titelstarts werden gedrosselt (höchstens einer alle 1,2 s, von mehreren Klicks zählt der letzte), schnelles Weiterschalten ebenso.
  - Nach zwei verweigerten Lizenzen in Folge pausiert die Engine, statt Titel um Titel zu überspringen, und die Oberfläche bietet „Neu anmelden“ an. Das verwirft die Sitzung (Cookies, Speicher, Gerätekennung); eine frische Sitzung hat die Sperre bisher jedes Mal aufgehoben.
  - Spulen und Weiterschalten laufen über die Wege, die Spotifys Seite selbst benutzt (ihre Knöpfe und Medientasten-Handler).
- Das Update (`src-tauri/src/update.rs`) lädt das Setup des neuesten GitHub-Releases und startet es still. Das Setup ist nicht signiert und wird nur über HTTPS und seine Größe geprüft.
- Nur Windows: Installer, Updates und Autostart gibt es nur dort, und dem Web-Player fehlt in der System-Webview von macOS und Linux der Kopierschutz.
