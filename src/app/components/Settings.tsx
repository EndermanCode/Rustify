// Settings, shown as a modal panel over the dimmed app.

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { engine } from '../../platform/engine'
import { REDUCED_MOTION } from '../motion'
import { notify, run, setSleep, usePlayback, usePlayerValue, type SleepTimer } from '../player'
import { freshLogin } from '../session'
import { Clock } from './Clock'
import { Equalizer } from './lists'
import { applyGlass, backgroundFromFile, updateSettings, useSettings, type Settings as SettingsData } from '../settings'
import { Slider } from './Slider'
import type { Update } from '../update'
import { currentSignal, useStageSignal } from '../stage/signal'

function Switch({ checked, onChange, label, hint }: { checked: boolean; onChange(value: boolean): void; label: string; hint?: string }) {
  return (
    <button type="button" className="setting" role="switch" aria-checked={checked} onClick={() => onChange(!checked)}>
      <span className="setting-text">
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <span className="switch" aria-hidden="true" />
    </button>
  )
}

function Segmented<T extends string>({ label, hint, value, options, onChange }: { label: string; hint?: string; value: T; options: readonly (readonly [T, string])[]; onChange(value: T): void }) {
  const group = useRef<HTMLDivElement>(null)
  const [thumb, setThumb] = useState<CSSProperties | null>(null)
  // One highlight that glides to the chosen option, rather than one switching off and another on.
  useLayoutEffect(() => {
    const el = group.current?.querySelector<HTMLElement>('[aria-checked="true"]')
    setThumb(el ? { width: el.offsetWidth, transform: `translateX(${el.offsetLeft}px)` } : null)
  }, [value, options])

  return (
    <div className="setting">
      <span className="setting-text">
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <div ref={group} className="segmented" role="radiogroup" aria-label={label}>
        {thumb && <span className="segmented-thumb" style={thumb} aria-hidden="true" />}
        {options.map(([key, text]) => (
          <button key={key} type="button" role="radio" aria-checked={key === value} onClick={() => onChange(key)}>
            {text}
          </button>
        ))}
      </div>
    </div>
  )
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="setting-group">
      <h3>{title}</h3>
      <div className="setting-list">{children}</div>
    </section>
  )
}

/** Says whether the lights have music to follow right now, and if not, why not. */
function SignalStatus() {
  const playing = usePlayback((state) => state?.isPlaying ?? false)
  const elsewhere = usePlayback((state) => state?.activeHere === false)
  const [live, setLive] = useState(() => currentSignal().live)
  const shown = useRef(live)
  useStageSignal(
    (signal) => {
      if (signal.live === shown.current) return
      shown.current = signal.live
      setLive(signal.live)
    },
    true,
    'heard'
  )
  const text = REDUCED_MOTION.matches
    ? 'Die Lichter stehen still, weil in Windows die Animationen ausgeschaltet sind.'
    : !playing
      ? 'Sobald Musik läuft, folgen ihr die Lichter.'
      : elsewhere
        ? 'Die Musik läuft auf einem anderen Gerät und ist hier nicht zu hören. Die Lichter laufen ohne sie.'
        : live
          ? 'Die Lichter folgen der Musik.'
          : 'Es kommt kein Ton an. Die Lichter laufen ohne Musik.'
  return (
    <div className="setting" role="status">
      <span className="setting-text">
        Signal
        <small>{text}</small>
      </span>
      <Equalizer paused={!playing || !live} />
    </div>
  )
}

const SLEEP_OPTIONS = [
  ['off', 'Aus'],
  ['15', '15 min'],
  ['30', '30 min'],
  ['60', '60 min'],
  ['track', 'Titelende']
] as const
type SleepKey = (typeof SLEEP_OPTIONS)[number][0]

const SHORTCUTS: [string, string][] = [
  ['Leertaste', 'Wiedergabe / Pause'],
  ['Strg + → / ←', 'Nächster / vorheriger Titel'],
  ['→ / ←', '5 Sekunden vor / zurück'],
  ['Strg + ↑ / ↓', 'Lauter / leiser'],
  ['M', 'Stumm'],
  ['Strg + K', 'Suche'],
  ['Strg + L', 'Now Playing ein / aus'],
  ['Strg + M', 'Mini-Player'],
  ['Alt + ← / →', 'Zurück / vor'],
  ['Strg + ,', 'Einstellungen']
]

/** The installed version, whether a newer one is out, and the means to look for one and install it. */
function UpdateRow({ version, update }: { version: string; update: Update }) {
  const busy = update.installing || update.search === 'searching'
  const text = update.installing
    ? 'Das Update wird geladen. Die App startet gleich neu …'
    : update.search === 'searching'
      ? 'Suche nach einer neueren Version …'
      : update.found
        ? `Version ${update.found} ist da.`
        : update.search === 'current'
          ? 'Du hast die neueste Version.'
          : update.search === 'failed'
            ? 'Die Suche hat nicht geklappt. Besteht eine Internetverbindung?'
            : 'Die App sucht auch von selbst nach neuen Versionen.'
  return (
    <div className="setting">
      <span className="setting-text">
        {version ? `Rustify ${version}` : 'Rustify'}
        <small role="status">{text}</small>
      </span>
      <span className="setting-actions">
        {busy ? (
          <span className="spinner" />
        ) : update.found ? (
          <button type="button" className="primary" onClick={update.install}>
            Aktualisieren
          </button>
        ) : (
          <button type="button" className="pill-btn" onClick={update.look}>
            Nach Updates suchen
          </button>
        )}
      </span>
    </div>
  )
}

export function Settings({ closing, update, onClose }: { closing?: boolean; update: Update; onClose(): void }) {
  const settings = useSettings()
  const sleep = usePlayerValue((data) => data.sleep)
  const panel = useRef<HTMLDivElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const [confirmReset, setConfirmReset] = useState(false)
  const [version, setVersion] = useState('')
  const [autostart, setAutostart] = useState(false)
  const [sleepKey, setSleepKey] = useState<SleepKey>(sleep.kind === 'track' ? 'track' : 'off')

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    panel.current?.focus()
    void engine.shell.version().then(setVersion, () => {})
    void engine.shell.autostart().then(setAutostart, () => {})
    return () => before?.focus?.()
  }, [])

  const set = (patch: Partial<SettingsData>): void => {
    if (!updateSettings(patch)) notify('Das konnte nicht gespeichert werden.')
  }

  const chooseAutostart = (on: boolean): void => {
    engine.shell.setAutostart(on).then(
      () => {
        setAutostart(on)
        // Started in the tray, the app is only of use if closing the window sends it back there.
        if (on && !settings.closeToTray) {
          set({ closeToTray: true })
          void engine.shell.setCloseToTray(true)
        }
      },
      () => notify('Der Autostart konnte nicht geändert werden.')
    )
  }

  const chooseSleep = (key: SleepKey): void => {
    setSleepKey(key)
    const timer: SleepTimer = key === 'off' ? { kind: 'off' } : key === 'track' ? { kind: 'track' } : { kind: 'at', at: Date.now() + Number(key) * 60_000 }
    setSleep(timer)
  }

  const chooseBackground = async (picked: File | undefined): Promise<void> => {
    if (!picked) return
    try {
      if (!updateSettings({ background: await backgroundFromFile(picked) })) notify('Das Bild ist zu groß zum Speichern.')
    } catch {
      notify('Dieses Bild konnte nicht gelesen werden.')
    }
  }

  return (
    <div className="scrim" data-state={closing ? 'closing' : 'open'} inert={closing} onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={panel} className="modal material-thick" role="dialog" aria-modal="true" aria-label="Einstellungen" tabIndex={-1}>
        <header className="modal-header">
          <h2>Einstellungen</h2>
          <button type="button" className="pill-btn" onClick={onClose}>
            Fertig
          </button>
        </header>

        <div className="modal-body">
          <Group title="Darstellung">
            <div className="setting">
              <span className="setting-text">
                Hintergrund
                <small>{settings.background ? 'Eigenes Bild' : 'Cover des aktuellen Titels'}</small>
              </span>
              <span className="setting-actions">
                {settings.background && (
                  <button type="button" className="pill-btn" onClick={() => set({ background: null })}>
                    Entfernen
                  </button>
                )}
                <button type="button" className="pill-btn" onClick={() => file.current?.click()}>
                  Bild wählen …
                </button>
                <input
                  ref={file}
                  type="file"
                  accept="image/*"
                  hidden
                  onChange={(e) => {
                    void chooseBackground(e.target.files?.[0])
                    e.target.value = ''
                  }}
                />
              </span>
            </div>
            <div className="setting">
              <span className="setting-text">
                Transparenz
                <small>{settings.glass < 0.15 ? 'Mattes Glas' : settings.glass < 0.7 ? 'Klareres Glas' : 'Liquid Glass'}</small>
              </span>
              <Slider
                className="setting-slider"
                label="Transparenz"
                value={settings.glass}
                valueText={(v) => `${Math.round(v * 100)} %`}
                step={0.05}
                // The surfaces follow the drag; the value is stored when it is let go.
                onDrag={applyGlass}
                onCommit={(glass) => {
                  applyGlass(glass)
                  set({ glass })
                }}
              />
            </div>
            <Switch label="Akzentfarbe aus dem Cover" checked={settings.accentFromCover} onChange={(accentFromCover) => set({ accentFromCover })} />
          </Group>

          <Group title="Bühne">
            <Switch
              label="Lichtshow"
              hint="Die Scheinwerfer in Now Playing folgen dem, was der Computer abspielt. Dafür wird nur gemessen, wie laut es ist; nichts wird aufgezeichnet."
              checked={settings.lightShow !== 'off'}
              onChange={(on) => set({ lightShow: on ? 'full' : 'off' })}
            />
            {settings.lightShow !== 'off' && <SignalStatus />}
            <Switch label="Video-Clips auf der Leinwand" hint="Hat ein Titel einen Clip, läuft er statt des Covers." checked={settings.showClip} onChange={(showClip) => set({ showClip })} />
            <Segmented
              label="Lyrics-Größe"
              value={settings.lyricSize}
              options={[
                ['s', 'Klein'],
                ['m', 'Mittel'],
                ['l', 'Groß']
              ]}
              onChange={(lyricSize) => set({ lyricSize })}
            />
          </Group>

          <Group title="Breites Fenster">
            <Segmented
              label="Leiste rechts"
              hint="Nutzt den freien Platz neben Bibliothek und Suche, sobald das Fenster breit genug ist."
              value={settings.sidePanel}
              options={[
                ['off', 'Aus'],
                ['queue', 'Warteschlange'],
                ['lyrics', 'Lyrics'],
                ['cover', 'Cover']
              ]}
              onChange={(sidePanel) => set({ sidePanel })}
            />
          </Group>

          <Group title="Uhr">
            <Switch label="Uhr in Now Playing" checked={settings.showClock} onChange={(showClock) => set({ showClock })} />
            {settings.showClock && (
              <>
                <div className="setting clock-preview">
                  <Clock preview />
                </div>
                <Segmented
                  label="Stil"
                  value={settings.clockStyle}
                  options={[
                    ['bold', 'Kräftig'],
                    ['light', 'Leicht'],
                    ['condensed', 'Schmal'],
                    ['serif', 'Serif']
                  ]}
                  onChange={(clockStyle) => set({ clockStyle })}
                />
                <Segmented
                  label="Größe"
                  value={settings.clockSize}
                  options={[
                    ['s', 'Klein'],
                    ['m', 'Mittel'],
                    ['l', 'Groß']
                  ]}
                  onChange={(clockSize) => set({ clockSize })}
                />
                <Switch label="Sekunden" checked={settings.clockSeconds} onChange={(clockSeconds) => set({ clockSeconds })} />
                <Switch label="Datum" checked={settings.clockDate} onChange={(clockDate) => set({ clockDate })} />
              </>
            )}
          </Group>

          <Group title="Wiedergabe">
            <Segmented label="Sleep-Timer" value={sleep.kind === 'off' ? 'off' : sleepKey} options={SLEEP_OPTIONS} onChange={chooseSleep} />
          </Group>

          <Group title="App">
            <Switch
              label="Beim Schließen weiterspielen"
              hint="Das Fenster verschwindet in den Infobereich neben der Uhr."
              checked={settings.closeToTray}
              onChange={(closeToTray) => {
                set({ closeToTray })
                void engine.shell.setCloseToTray(closeToTray)
              }}
            />
            <Switch
              label="Mit Windows starten"
              hint="Rustify wartet nach der Anmeldung im Infobereich. Der Player ist dann schon bereit, wenn du das Fenster öffnest."
              checked={autostart}
              onChange={chooseAutostart}
            />
            <Segmented
              label="Updates"
              hint="Dev bietet auch Vorabversionen an. Sie erscheinen früher und sind weniger erprobt."
              value={settings.updateChannel}
              options={[
                ['stable', 'Stabil'],
                ['dev', 'Dev']
              ]}
              onChange={(updateChannel) => set({ updateChannel })}
            />
            <UpdateRow version={version} update={update} />
          </Group>

          <Group title="Konto">
            <div className="setting">
              <span className="setting-text">
                Abmelden
                <small>Meldet dich bei Spotify ab.</small>
              </span>
              <button
                type="button"
                className="pill-btn"
                onClick={() => {
                  onClose()
                  run((api) => api.logout())
                }}
              >
                Abmelden
              </button>
            </div>
            <div className="setting">
              <span className="setting-text">
                Sitzung zurücksetzen
                <small>Hilft, wenn Titel nach wenigen Sekunden überspringen. Du meldest dich danach neu an.</small>
              </span>
              {confirmReset ? (
                <span className="setting-actions">
                  <button type="button" className="pill-btn" onClick={() => setConfirmReset(false)}>
                    Abbrechen
                  </button>
                  <button
                    type="button"
                    className="pill-btn is-danger"
                    onClick={() => {
                      onClose()
                      void freshLogin().catch(() => notify('Die Sitzung konnte nicht zurückgesetzt werden.'))
                    }}
                  >
                    Zurücksetzen
                  </button>
                </span>
              ) : (
                <button type="button" className="pill-btn" onClick={() => setConfirmReset(true)}>
                  Zurücksetzen …
                </button>
              )}
            </div>
          </Group>

          <Group title="Tastenkürzel">
            <dl className="shortcuts">
              {SHORTCUTS.map(([keys, what]) => (
                <div key={keys}>
                  <dt>{what}</dt>
                  <dd>{keys}</dd>
                </div>
              ))}
            </dl>
          </Group>

          {version && <p className="modal-foot">Rustify {version} · inoffiziell, nicht von Spotify</p>}
        </div>
      </div>
    </div>
  )
}
