# Rustify

> **Info:** Dieses Programm ist „vibe coded“ – der Code wurde größtenteils mit Hilfe von KI geschrieben.

Ein eigener Desktop-Player für Spotify, bei dem sich Musikhören wie ein Konzert anfühlt: Now Playing ist eine Bühne mit Leinwand, Setlist und synchronen Lyrics.

Du meldest dich ganz normal mit deinem Spotify-Konto an. Ein Developer-Konto oder eine Client-ID brauchst du nicht.

> **Hinweis:** Die App ist inoffiziell und steht in keiner Verbindung zu Spotify. Sie ist von Spotifys Nutzungsbedingungen nicht gedeckt und kann nach Änderungen bei Spotify vorübergehend nicht funktionieren. Nutzung auf eigene Verantwortung.

## Funktionen

- **Now Playing als Spotlight:** Cover oder Clip über das ganze Fenster, darüber eine große, schmale Uhr in der Farbe des Covers, die gerade gesungene Zeile riesig in der Mitte oder ein Cover-Karussell mit dem, was lief und was kommt – die Warteschlange schwebt auf einer Glaskarte daneben
- **Now Playing als Bühne:** Cover oder Video-Clip auf einer LED-Leinwand, die Lyrics groß daneben, die Warteschlange als Setlist, in der ein Klick direkt zu einem Titel springt – in einer Ansicht, die aus der Leiste aufsteigt und sich wieder nach unten ziehen lässt
- **Stöbern:** Suche, Bibliothek, Playlists, Alben und Künstlerseiten, mit Zurück/Vor
- **In Listen suchen:** ein Suchfeld in jeder Playlist und jedem Album findet Titel nach Name, Künstler oder Album – auch in langen Listen, die dafür ganz geladen werden
- **Playlists pflegen:** Titel per Rechtsklick zu Playlists und Lieblingssongs hinzufügen und wieder entfernen
- **Jam (in Erprobung):** einen Jam starten und per Link oder Spotify-Code dazu einladen, einem Jam per Einladungslink beitreten, sehen, wer dabei ist
- **Spotify Connect:** Wiedergabe auf ein anderes Gerät legen – oder Handy und Desktop-App von hier aus fernsteuern, samt Titel, Cover, Warteschlange und Lyrics
- **Mini-Player:** kleines Fenster, das immer im Vordergrund bleibt
- **Taskleiste:** Zurück, Wiedergabe/Pause und Weiter direkt in der Fenstervorschau, wenn du über das Symbol in der Taskleiste fährst
- **Im Hintergrund:** Symbol im Infobereich mit Wiedergabe-Befehlen; auf Wunsch läuft die Musik beim Schließen weiter
- **Mit Windows starten:** auf Wunsch wartet Rustify nach der Anmeldung im Infobereich, und der Player ist sofort da, wenn du das Fenster öffnest
- **Sleep-Timer:** nach einer festen Zeit oder am Ende des Titels
- **Eigene Engine in Rust:** Verbindung zu Spotify, Ton und alle Befehle laufen in Rustify selbst, ohne Browserfenster im Hintergrund; wer möchte, wechselt auf Spotifys Web-Player
- **Aussehen:** eigenes Hintergrundbild, Akzentfarbe aus dem Cover, Transparenz, Lyrics-Größe, Uhr in vier Stilen und drei Größen

## Voraussetzungen

- Windows 10 oder 11 (64 Bit)
- Spotify Premium (ohne Premium spielt die App nichts ab)
- Microsoft WebView2 – bei Windows 11 bereits vorhanden

macOS und Linux werden nicht unterstützt.

## Installation

1. Lade unter [Releases](https://github.com/EndermanCode/Rustify/releases/latest) die Datei `Rustify_<Version>_x64-setup.exe` herunter.
2. Starte das Setup. Es installiert nur für dein Benutzerkonto und braucht keine Administratorrechte.
3. Das Setup ist nicht signiert, deshalb warnt Windows SmartScreen beim ersten Start. Mit **Weitere Informationen → Trotzdem ausführen** geht es weiter.
4. Öffne „Rustify“ über das Startmenü und klicke auf **Im Browser anmelden**. Du meldest dich dort auf Spotifys eigener Seite an; danach geht es in Rustify von selbst weiter.

**Aktualisieren:** Die App sucht selbst nach neuen Versionen und fragt dich, ob sie aktualisieren soll. Sagst du ja, installiert sie das Update im Hintergrund und startet neu. Unter *Einstellungen → Allgemein* kannst du auch von Hand suchen lassen und siehst, welche Version du hast.

**Deinstallieren:** über *Einstellungen → Apps* in Windows.

## Tastenkürzel

| Taste | Aktion |
| --- | --- |
| Leertaste | Wiedergabe / Pause |
| Strg + → / ← | Nächster / vorheriger Titel |
| → / ← | 5 Sekunden vor / zurück |
| Strg + ↑ / ↓ | Lauter / leiser |
| M | Stumm |
| Strg + K | Suche |
| Strg + F | In der geöffneten Playlist oder im Album suchen |
| Strg + L | Now Playing ein / aus |
| Strg + M | Mini-Player |
| Alt + ← / → | Zurück / vor |
| Strg + , | Einstellungen |

## Zwei Engines

Was mit Spotify spricht und den Ton macht, ist die *Engine*. Davon gibt es zwei, umzuschalten unter *Einstellungen → Konto → Engine*; die App startet dafür kurz neu. Jede hat ihre eigene Anmeldung.

- **Rust** (Standard): Rustifys eigene Engine, auf Grundlage des freien Projekts [librespot](https://github.com/librespot-org/librespot). Die Anmeldung läuft in deinem Browser.
- **Web-Player:** Spotifys Webseite, unsichtbar im Hintergrund. So lief Rustify bisher; sie ist noch da, falls die eigene Engine nicht will.

**Woher der Ton kommt:** Spotify gibt die Musik neuerer Konten nur noch an den eigenen Player heraus, nicht an librespot. Merkt Rustify das, übernimmt Spotifys Web-Player unsichtbar den Ton; Suche, Bibliothek, Playlists und Lyrics bleiben bei der Rust-Engine. Das passiert von selbst. Falls der Player noch keine Anmeldung hat, fragt Rustify einmal danach.

> **Die Rust-Engine ist neu und wenig erprobt.** Klappt etwas nicht, kommst du direkt im Anmeldebildschirm mit **Stattdessen Spotifys Web-Player verwenden** oder unter *Einstellungen → Konto* zurück zum bisherigen Weg.

Die Oberfläche selbst ist weiterhin eine Web-Oberfläche (React) und wird von Microsoft WebView2 gezeichnet.

## Wenn etwas nicht klappt

**Ich komme mit der Anmeldung nicht weiter.** Im Anmeldebildschirm steht, was schiefging. Über den kleinen Knopf darunter startet Rustify mit der anderen Engine neu.

**Titel werden nach wenigen Sekunden übersprungen (Web-Player).** Spotify verweigert der App dann zeitweise die Wiedergabe. Die App pausiert in diesem Fall von selbst und bietet **Neu anmelden** an – danach läuft es wieder. Es hilft, nicht sehr schnell hintereinander durch viele Titel zu springen.

**Play reagiert direkt nach dem Start nicht sofort.** Rustify zeigt gleich, was zuletzt lief; die Verbindung zu Spotify muss aber erst stehen; mit dem Web-Player dauert das einige Sekunden. Ein Klick auf Play in dieser Zeit wird gemerkt und ausgeführt, sobald Spotify bereit ist. Mit *Einstellungen → Allgemein → Mit Windows starten* läuft Rustify schon, bevor du es öffnest.

**Die App bleibt beim Laden hängen oder zeigt nichts an.** Melde dich in den Einstellungen unter *Konto* ab und wieder an, oder wechsle dort die Engine. Hilft das nicht, kann Spotify etwas geändert haben; schau dann nach einer neueren Version.

**Der Jam startet nicht oder niemand hört etwas.** Jams laufen über eine Schnittstelle, die Spotify für seine eigenen Apps gebaut hat und die sich jederzeit ändern kann. Klappt es nicht, starte den Jam in der Spotify-App am Handy – Rustify zeigt ihn dann an und du kannst hier weiter steuern.

**Ein Fehler oder ein Wunsch?** Erstelle ein [Issue](https://github.com/EndermanCode/Rustify/issues).

## Datenschutz

Die App spricht mit Spotify und fragt außerdem bei GitHub nach, ob es eine neue Version gibt – dabei wird nichts über dich oder dein Konto übertragen. Deine Anmeldung bleibt auf deinem Rechner.

## Für Entwickler

Aufbau, Build und Diagnose stehen in [DEVELOPMENT.md](DEVELOPMENT.md).
