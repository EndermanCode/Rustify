# Rustify – Entwicklung

Eigener Desktop-Player für Spotify im Glas-Look: Now-Playing-Ansicht mit Uhr, Cover, Queue und synchronen Lyrics, dazu Suche, Bibliothek, Playlists, Alben und Künstlerseiten.

Die App meldet sich ganz normal bei Spotify an – ohne Developer-Konto und ohne Client-ID.

> **Stand:** Oberfläche, Datenabruf, Befehle und Installer sind fertig. Dass Spotify der App zeitweise die Wiedergabe-Lizenzen verweigert, lässt sich von der App aus nicht verhindern; sie begrenzt den Schaden und bietet die Abhilfe direkt an (siehe „Bekannte Probleme“).

## Funktionen

- **Now Playing** als Blatt, das aus der Leiste aufsteigt und sich wieder nach unten ziehen lässt: Uhr, Cover, Warteschlange, synchrone Lyrics
- Suche, Bibliothek, Playlists, Alben, Künstlerseiten, mit Zurück/Vor und Kontextmenü pro Titel
- Lange Listen laden beim Scrollen nach
- Geräteauswahl (Spotify Connect), Lautstärke, Zufall, Wiederholen
- Spielt ein anderes Gerät (Handy, Desktop-App), zeigt die App trotzdem Titel, Cover, Warteschlange und Lyrics und steuert es fern
- Titel per Kontextmenü zu Playlists und Lieblingssongs hinzufügen oder wieder entfernen; ein Häkchen zeigt, wo er schon ist. Plus-Knopf neben dem laufenden Titel für die Lieblingssongs
- Uhr mit vier Stilen, drei Größen, Sekunden und Datum (Einstellungen → Uhr)
- Mini-Player (kleines Fenster, immer im Vordergrund)
- Symbol im Infobereich mit Wiedergabe-Befehlen; auf Wunsch läuft die Musik beim Schließen weiter
- Sleep-Timer, eigenes Hintergrundbild, Akzentfarbe aus dem Cover
- Tastenkürzel (Liste in den Einstellungen)

## Wie es funktioniert

Die App ist eine Tauri-2-Anwendung (Rust) mit zwei Fenstern:

- **Hauptfenster:** die eigene React-Oberfläche.
- **Engine-Fenster (unsichtbar):** Spotifys offizieller Web-Player `open.spotify.com` in Microsofts WebView2. Er übernimmt Login, Kopierschutz und Ton und wird nur zum Anmelden sichtbar.

Ein in das Engine-Fenster eingefügtes Skript beobachtet den Datenverkehr der Seite und spricht dieselben internen Schnittstellen an wie sie: den geteilten Wiedergabe-Status (inklusive Queue), die GraphQL-Abfragen für Suche und Bibliothek, die Player-Befehle und die Lyrics. Beide Fenster tauschen sich über Tauri-Events aus.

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

Die Oberfläche im Browser kennt Schalter für Zustände, kombinierbar mit `&`: `?login`, `?idle`, `?elsewhere`, `?nolyrics`, `?blocked`, `?browse`, `?open=spotify:album:mock0` (oder `open=search`), `?settings`, `?mini`, `?chrome` (Fensterknöpfe zeigen), `?set={"clockStyle":"serif"}` (Einstellungen ausprobieren).

## Installer

`npm run build` erzeugt `Rustify_<Version>_x64-setup.exe` unter `%LOCALAPPDATA%\rustify-build\target\release\bundle\nsis`. Das Setup installiert für den aktuellen Benutzer (keine Administratorrechte), legt einen Startmenü-Eintrag an und bringt einen Deinstaller mit. Es ist nicht signiert; Windows SmartScreen fragt deshalb beim ersten Start nach.

## Versionen und Releases

Jeder Push auf `main` baut das Setup und veröffentlicht es als neues Release. Die Versionsnummer zählt dabei von selbst hoch: einen Patch-Schritt über dem neuesten Release (`scripts/next-version.mjs`). Für eine neue Minor- oder Major-Version trägt man sie in `src-tauri/tauri.conf.json` ein; ist sie höher als das neueste Release, gilt sie. Die Nummer wird nur für den Build gesetzt und nicht zurück ins Repository geschrieben.

Ein Push auf den Branch `dev` (oder ein von Hand gestarteter Lauf auf einem anderen Branch als `main`) ergibt eine Vorabversion: die kommende stabile Nummer mit `-dev.N`, bei GitHub als Pre-release markiert. Die App bietet sie nur an, wenn in den Einstellungen unter *App → Updates* „Dev“ gewählt ist. Das stabile Release mit derselben Nummer ist neuer als alle seine Vorabversionen.

## Aufbau

| Ordner | Inhalt |
| --- | --- |
| `src/core` | Reine Logik mit Tests: Protokoll zwischen den Fenstern, Umwandlung von Spotifys Antworten, Lyrics-Zeitlogik, Akzentfarbe |
| `src/engine` | Skript für Spotifys Seite: Beobachtung (`net.ts`), Abrufe und Befehle (`api.ts`), Titelangaben für fremde Geräte (`meta.ts`), Änderungen an Playlists und Lieblingssongs (`mutations.ts`), in welchen Playlists ein Titel schon ist (`membership.ts`), Diagnoselauf (`selftest.ts`) |
| `src/platform` | Verbindung der Oberfläche zur Engine, plus Beispiel-Engine für den Browser |
| `src/app` | React-Oberfläche: Ansichten, Komponenten, Styles |
| `src-tauri` | Rust-Hülle: Fenster, Einbetten des Engine-Skripts, Berechtigungen |
| `reference/spike` | Testskripte aus der Machbarkeitsprüfung |

Der Build-Ordner von Rust liegt bewusst außerhalb des Projekts (`src-tauri/.cargo/config.toml`), damit Nextcloud nicht mehrere GB synchronisiert.

## Diagnose

`RUSTIFY_SELFTEST=1` lässt die Engine nach dem Start einen Prüflauf gegen den echten Player fahren. `RUSTIFY_PROBE=1` startet nichts, sondern schreibt 15 s nach dem Start einmal auf, wie der Wiedergabe-Status gerade aussieht (nur Feldnamen und Statuscodes). Ergebnisse und Fehler der Engine stehen in `%LOCALAPPDATA%\local.spotifyreskin.app\logs\engine.log` (ohne Token).

## Bekannte Probleme

- **Lizenz-Sperre:** Spotify verweigert der Sitzung der App zeitweise alle Wiedergabe-Lizenzen; Titel werden dann nach wenigen Sekunden übersprungen. Sehr wahrscheinlich auslösend: Aufrufe von Spotifys öffentlicher Web-API mit dieser Sitzung (deshalb ist sie im Code tabu). Vermutlich auslösend: sehr schnelle Titelwechsel. Was die App dagegen tut:
  - Titelstarts werden gedrosselt (höchstens einer alle 1,2 s, von mehreren Klicks zählt der letzte), schnelles Weiterschalten ebenso.
  - Nach zwei verweigerten Lizenzen in Folge pausiert die Engine, statt Titel um Titel zu überspringen, und die Oberfläche bietet „Neu anmelden“ an. Das verwirft die Sitzung (Cookies, Speicher, Gerätekennung); eine frische Sitzung hat die Sperre bisher jedes Mal aufgehoben.
  - Spulen und Weiterschalten laufen über die Wege, die Spotifys Seite selbst benutzt (ihre Knöpfe und Medientasten-Handler).
- Das Update (`src-tauri/src/update.rs`) lädt das Setup des neuesten GitHub-Releases und startet es still. Das Setup ist nicht signiert und wird nur über HTTPS und seine Größe geprüft.
- Nur Windows: auf macOS und Linux bringt die System-Webview den nötigen Kopierschutz nicht mit.
