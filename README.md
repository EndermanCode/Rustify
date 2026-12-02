# Rustify

Ein eigener Desktop-Player für Spotify, bei dem sich Musikhören wie ein Konzert anfühlt: Now Playing ist eine Bühne mit Leinwand, synchronen Lyrics und einer Lichtshow, die der Musik folgt.

Du meldest dich ganz normal mit deinem Spotify-Konto an. Ein Developer-Konto oder eine Client-ID brauchst du nicht.

> **Hinweis:** Die App ist inoffiziell und steht in keiner Verbindung zu Spotify. Sie ist von Spotifys Nutzungsbedingungen nicht gedeckt und kann nach Änderungen bei Spotify vorübergehend nicht funktionieren. Nutzung auf eigene Verantwortung.

## Funktionen

- **Now Playing als Bühne:** Cover oder Video-Clip auf einer LED-Leinwand, die Lyrics groß daneben, die Warteschlange als Setlist, in der ein Klick direkt zu einem Titel springt – in einer Ansicht, die aus der Leiste aufsteigt und sich wieder nach unten ziehen lässt
- **Lichtshow:** Scheinwerfer in den Farben des Covers folgen der Musik: wenige warme Spots in ruhigen Passagen, die volle Bühne, wenn es laut wird, ein Lichtstoß beim Drop. Die Scheinwerfer blitzen auf dem Beat auf, aber nie öfter als dreimal pro Sekunde; in den Einstellungen dezenter oder ganz aus
- **Stöbern:** Suche, Bibliothek, Playlists, Alben und Künstlerseiten, mit Zurück/Vor
- **Playlists pflegen:** Titel per Rechtsklick zu Playlists und Lieblingssongs hinzufügen und wieder entfernen
- **Spotify Connect:** Wiedergabe auf ein anderes Gerät legen – oder Handy und Desktop-App von hier aus fernsteuern, samt Titel, Cover, Warteschlange und Lyrics
- **Mini-Player:** kleines Fenster, das immer im Vordergrund bleibt
- **Im Hintergrund:** Symbol im Infobereich mit Wiedergabe-Befehlen; auf Wunsch läuft die Musik beim Schließen weiter
- **Mit Windows starten:** auf Wunsch wartet Rustify nach der Anmeldung im Infobereich, und der Player ist sofort da, wenn du das Fenster öffnest
- **Sleep-Timer:** nach einer festen Zeit oder am Ende des Titels
- **Aussehen:** eigenes Hintergrundbild, Akzentfarbe aus dem Cover, Transparenz, Lyrics-Größe, Uhr in vier Stilen und drei Größen

## Voraussetzungen

- Windows 10 oder 11 (64 Bit)
- Spotify Premium
- Microsoft WebView2 – bei Windows 11 bereits vorhanden

macOS und Linux werden nicht unterstützt.

## Installation

1. Lade unter [Releases](https://github.com/EndermanCode/Rustify/releases/latest) die Datei `Rustify_<Version>_x64-setup.exe` herunter.
2. Starte das Setup. Es installiert nur für dein Benutzerkonto und braucht keine Administratorrechte.
3. Das Setup ist nicht signiert, deshalb warnt Windows SmartScreen beim ersten Start. Mit **Weitere Informationen → Trotzdem ausführen** geht es weiter.
4. Öffne „Rustify“ über das Startmenü und melde dich mit deinem Spotify-Konto an.

**Aktualisieren:** Die App sucht selbst nach neuen Versionen und fragt dich, ob sie aktualisieren soll. Sagst du ja, installiert sie das Update im Hintergrund und startet neu. Unter *Einstellungen → App* kannst du auch von Hand suchen lassen und siehst, welche Version du hast.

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
| Strg + L | Now Playing ein / aus |
| Strg + M | Mini-Player |
| Alt + ← / → | Zurück / vor |
| Strg + , | Einstellungen |

## Wenn etwas nicht klappt

**Titel werden nach wenigen Sekunden übersprungen.** Spotify verweigert der App dann zeitweise die Wiedergabe. Die App pausiert in diesem Fall von selbst und bietet **Neu anmelden** an – danach läuft es wieder. Es hilft, nicht sehr schnell hintereinander durch viele Titel zu springen.

**Der Player braucht nach dem Start lange.** Spotify muss im Hintergrund erst laden; das dauert einige Sekunden. Mit *Einstellungen → App → Mit Windows starten* läuft Rustify schon, bevor du es öffnest.

**Die App bleibt beim Laden hängen oder zeigt nichts an.** Melde dich in den Einstellungen unter *Konto* ab und wieder an. Hilft das nicht, kann Spotify etwas geändert haben; schau dann nach einer neueren Version.

**Ein Fehler oder ein Wunsch?** Erstelle ein [Issue](https://github.com/EndermanCode/Rustify/issues).

## Datenschutz

Die App spricht mit Spotify und fragt außerdem bei GitHub nach, ob es eine neue Version gibt – dabei wird nichts über dich oder dein Konto übertragen. Deine Anmeldung bleibt auf deinem Rechner.

## Für Entwickler

Aufbau, Build und Diagnose stehen in [DEVELOPMENT.md](DEVELOPMENT.md).

**Die Lichter reagieren nicht auf die Musik.** Die Lichtshow richtet sich nach dem, was dein PC gerade über das Standard-Ausgabegerät abspielt. Unter *Einstellungen → Bühne → Signal* steht, ob Ton ankommt. Läuft die Musik auf einem anderen Gerät (Handy, Lautsprecher über Spotify Connect), ist sie am PC nicht zu hören, und die Lichter laufen ruhig ohne sie. Bei Bluetooth-Kopfhörern können die Lichter dem Ton einen Moment voraus sein.

**Die Lichter reagieren auch auf andere Töne.** Das stimmt: Sie hören alles, was der PC ausgibt, solange in Rustify Musik läuft. Gemessen wird nur die Lautstärke; aufgezeichnet oder gespeichert wird nichts.
