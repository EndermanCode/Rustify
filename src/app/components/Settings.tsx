// Settings, shown as a modal panel over the dimmed app, in tabs: one part of them at a time.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { engine } from '../../platform/engine'
import { notify, run, setSleep, usePlayerValue, type SleepTimer } from '../player'
import { freshLogin } from '../session'
import { Clock } from './Clock'
import { applyGlass, setBackground, updateSettings, useSettings, type Settings as SettingsData } from '../settings'
import { Segmented } from './Segmented'
import { Slider } from './Slider'
import type { Update } from '../update'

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

function Choice<T extends string>({ label, hint, value, options, onChange }: { label: string; hint?: string; value: T; options: readonly (readonly [T, string])[]; onChange(value: T): void }) {
  return (
    <div className="setting">
      <span className="setting-text">
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <Segmented label={label} value={value} options={options} onChange={onChange} />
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

/** The parts the settings come in. */
type Tab = 'look' | 'stage' | 'app' | 'account' | 'keys'
const TABS: readonly (readonly [Tab, string])[] = [
  ['look', 'Aussehen'],
  ['stage', 'Now Playing'],
  ['app', 'Allgemein'],
  ['account', 'Konto'],
  ['keys', 'Tasten']
]
/** The part that was open last; the settings come back to it for as long as the app runs. `?settings=keys` opens one in the preview. */
let lastTab: Tab = TABS.find(([key]) => key === new URLSearchParams(location.search).get('settings'))?.[0] ?? 'look'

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
  ['Strg + F', 'In der geöffneten Liste suchen'],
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
  const [tab, setTab] = useState(lastTab)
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

  const chooseTab = (next: Tab): void => {
    lastTab = next
    setTab(next)
    setConfirmReset(false)
  }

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
      await setBackground(picked)
    } catch {
      notify('Dieses Bild konnte nicht gelesen oder gespeichert werden.')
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
        <div className="modal-tabs">
          <Segmented pill label="Bereich der Einstellungen" value={tab} options={TABS} onChange={chooseTab} />
        </div>

        {/* Keyed by the tab, so that each arrives afresh and at its top. */}
        <div className="modal-body" key={tab}>
          {tab === 'look' && (
            <>
              <Group title="Hintergrund und Farbe">
                <div className="setting">
                  <span className="setting-text">
                    Hintergrund
                    <small>{settings.background ? 'Eigenes Bild' : 'Cover des aktuellen Titels'}</small>
                  </span>
                  <span className="setting-actions">
                    {settings.background && (
                      <button type="button" className="pill-btn" onClick={() => void setBackground(null).catch(() => notify('Das Bild konnte nicht entfernt werden.'))}>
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
                <Switch label="Akzentfarbe aus dem Cover" hint="Knöpfe und Regler nehmen die Farbe dessen an, was gerade läuft." checked={settings.accentFromCover} onChange={(accentFromCover) => set({ accentFromCover })} />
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
              </Group>

              <Group title="Breites Fenster">
                <Choice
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
            </>
          )}

          {tab === 'stage' && (
            <>
              <Group title="Leinwand">
                <Switch label="Video-Clips auf der Leinwand" hint="Hat ein Titel einen Clip, läuft er statt des Covers." checked={settings.showClip} onChange={(showClip) => set({ showClip })} />
                <Choice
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

              <Group title="Uhr">
                <Switch label="Uhr in Now Playing" checked={settings.showClock} onChange={(showClock) => set({ showClock })} />
                {settings.showClock && (
                  <>
                    <div className="setting clock-preview">
                      <Clock preview />
                    </div>
                    <Choice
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
                    <Choice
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
            </>
          )}

          {tab === 'app' && (
            <>
              <Group title="Start und Hintergrund">
                <Switch
                  label="Mit Windows starten"
                  hint="Rustify wartet nach der Anmeldung im Infobereich. Der Player ist dann schon bereit, wenn du das Fenster öffnest."
                  checked={autostart}
                  onChange={chooseAutostart}
                />
                <Switch
                  label="Beim Schließen weiterspielen"
                  hint="Das Fenster verschwindet in den Infobereich neben der Uhr."
                  checked={settings.closeToTray}
                  onChange={(closeToTray) => {
                    set({ closeToTray })
                    void engine.shell.setCloseToTray(closeToTray)
                  }}
                />
              </Group>

              <Group title="Wiedergabe">
                <Choice label="Sleep-Timer" hint="Pausiert nach der gewählten Zeit oder am Ende des Titels." value={sleep.kind === 'off' ? 'off' : sleepKey} options={SLEEP_OPTIONS} onChange={chooseSleep} />
              </Group>

              <Group title="Updates">
                <UpdateRow version={version} update={update} />
                <Choice
                  label="Kanal"
                  hint="Dev bietet auch Vorabversionen an. Sie erscheinen früher und sind weniger erprobt."
                  value={settings.updateChannel}
                  options={[
                    ['stable', 'Stabil'],
                    ['dev', 'Dev']
                  ]}
                  onChange={(updateChannel) => set({ updateChannel })}
                />
              </Group>
            </>
          )}

          {tab === 'account' && (
            <Group title="Spotify">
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
                  <small>Hilft, wenn Titel nach wenigen Sekunden überspringen. Du meldest dich danach neu an; deine Einstellungen bleiben.</small>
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
          )}

          {tab === 'keys' && (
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
          )}
        </div>

        {version && <p className="modal-foot">Rustify {version} · inoffiziell, nicht von Spotify</p>}
      </div>
    </div>
  )
}
