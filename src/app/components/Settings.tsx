// Settings, shown as a modal panel over the dimmed app, in tabs: one part of them at a time.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { engine } from '../../platform/engine'
import { notify, run, setSleep, usePlayerValue, type SleepTimer } from '../player'
import { freshLogin, switchEngine, useNativeEngine } from '../session'
import { Clock } from './Clock'
import { Info } from './Info'
import { useDialog } from './dialog'
import { applyGlass, setBackground, updateSettings, useSettings, type Settings as SettingsData } from '../settings'
import { Segmented } from './Segmented'
import { Slider } from './Slider'
import type { Update } from '../update'

/** What a setting is called, with an "i" beside it where there is more to say than fits a name. */
function Label({ children, info }: { children: string; info?: string }) {
  return (
    <span className="setting-label">
      {children}
      {info && <Info about={children} text={info} />}
    </span>
  )
}

function Switch({ checked, onChange, label, info }: { checked: boolean; onChange(value: boolean): void; label: string; info?: string }) {
  return (
    // The whole row takes the click, as a switch on a wall takes a hand anywhere on it; the switch
    // itself is what the keyboard and a screen reader find.
    <div className="setting is-switch" onClick={() => onChange(!checked)}>
      <Label info={info}>{label}</Label>
      <button
        type="button"
        className="switch"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={(e) => {
          e.stopPropagation()
          onChange(!checked)
        }}
      />
    </div>
  )
}

function Choice<T extends string>({ label, info, value, options, onChange }: { label: string; info?: string; value: T; options: readonly (readonly [T, string])[]; onChange(value: T): void }) {
  return (
    <div className="setting">
      <Label info={info}>{label}</Label>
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
  // Said only while there is something to say; that the app also looks by itself is behind the "i".
  const status = update.installing
    ? 'Wird geladen, die App startet gleich neu …'
    : update.search === 'searching'
      ? 'Suche läuft …'
      : update.found
        ? `Version ${update.found} ist da.`
        : update.search === 'current'
          ? 'Du hast die neueste Version.'
          : update.search === 'failed'
            ? 'Suche fehlgeschlagen. Besteht eine Internetverbindung?'
            : null
  return (
    <div className="setting">
      <span className="setting-text">
        <Label info="Die App sucht auch von selbst nach neuen Versionen: kurz nach dem Start und danach alle paar Stunden.">{version ? `Rustify ${version}` : 'Rustify'}</Label>
        <small role="status">{status}</small>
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
  const panel = useDialog()
  const file = useRef<HTMLInputElement>(null)
  const [tab, setTab] = useState(lastTab)
  const [confirmReset, setConfirmReset] = useState(false)
  const running: SettingsData['engine'] = useNativeEngine() ? 'native' : 'web'
  /** The other engine was chosen; the app has to start anew for it, which is asked first. */
  const [wantedEngine, setWantedEngine] = useState<SettingsData['engine'] | null>(null)
  const [restarting, setRestarting] = useState(false)
  const [version, setVersion] = useState('')
  const [autostart, setAutostart] = useState(false)

  useEffect(() => {
    void engine.shell.version().then(setVersion, () => {})
    void engine.shell.autostart().then(setAutostart, () => {})
  }, [])

  const chooseTab = (next: Tab): void => {
    lastTab = next
    setTab(next)
    setConfirmReset(false)
    setWantedEngine(null)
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
    const timer: SleepTimer = key === 'off' ? { kind: 'off' } : key === 'track' ? { kind: 'track' } : { kind: 'at', at: Date.now() + Number(key) * 60_000, minutes: Number(key) }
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
                  <Label info="Ohne eigenes Bild liegt das Cover des laufenden Titels weichgezeichnet im Hintergrund.">Hintergrund</Label>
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
                <Switch label="Akzentfarbe aus dem Cover" info="Knöpfe und Regler nehmen die Farbe des Covers an, das gerade läuft." checked={settings.accentFromCover} onChange={(accentFromCover) => set({ accentFromCover })} />
                <div className="setting">
                  <Label info="Wie klar die Glasflächen sind: ganz links mattes, dunkles Glas, ganz rechts fast klares.">Transparenz</Label>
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
                  info="Zeigt neben der Ansicht die Warteschlange, die Lyrics oder das Cover – sobald das Fenster breit genug ist."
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
                <Choice
                  label="Ansicht"
                  info="Spotlight füllt das Fenster mit dem Cover oder Clip, darüber Uhr und Lyrics. Bühne zeigt alles auf einer LED-Leinwand."
                  value={settings.stageLayout}
                  options={[
                    ['spotlight', 'Spotlight'],
                    ['stage', 'Bühne']
                  ]}
                  onChange={(stageLayout) => set({ stageLayout })}
                />
                <Switch label="Video-Clips auf der Leinwand" info="Hat ein Titel einen Clip, läuft er auf der Leinwand statt des Covers." checked={settings.showClip} onChange={(showClip) => set({ showClip })} />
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
                    <div className={`setting clock-preview${settings.stageLayout === 'spotlight' ? ' is-spot' : ''}`}>
                      <Clock preview />
                    </div>
                    {settings.stageLayout === 'stage' && (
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
                    )}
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
                  info="Rustify wartet nach der Anmeldung im Infobereich. Der Player ist dann schon bereit, wenn du das Fenster öffnest."
                  checked={autostart}
                  onChange={chooseAutostart}
                />
                <Switch
                  label="Beim Schließen weiterspielen"
                  info="Das Fenster verschwindet in den Infobereich neben der Uhr, die Musik läuft weiter."
                  checked={settings.closeToTray}
                  onChange={(closeToTray) => {
                    set({ closeToTray })
                    void engine.shell.setCloseToTray(closeToTray)
                  }}
                />
              </Group>

              <Group title="Wiedergabe">
                <Choice label="Sleep-Timer" info="Pausiert die Wiedergabe nach der gewählten Zeit oder am Ende des laufenden Titels." value={sleep.kind === 'at' ? (String(sleep.minutes) as SleepKey) : sleep.kind} options={SLEEP_OPTIONS} onChange={chooseSleep} />
              </Group>

              <Group title="Updates">
                <UpdateRow version={version} update={update} />
                <Choice
                  label="Kanal"
                  info="Dev bietet auch Vorabversionen an. Sie erscheinen früher und sind weniger erprobt."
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
            <>
              <Group title="Spotify">
                <div className="setting">
                  <Label info={running === 'native' ? 'Vergisst die Anmeldung auf diesem Rechner. Du meldest dich danach wieder im Browser an; deine Einstellungen bleiben.' : undefined}>Abmelden</Label>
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
                {/* The web player's session is more than its login; with Rustify's own engine, logging out is all there is. */}
                {running === 'web' && (
                  <div className="setting">
                    <Label info="Hilft, wenn Titel nach wenigen Sekunden überspringen. Du meldest dich danach neu an; deine Einstellungen bleiben.">Sitzung zurücksetzen</Label>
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
                            freshLogin()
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
                )}
              </Group>

              <Group title="Verbindung zu Spotify">
                <Choice
                  label="Engine"
                  info="Rust ist Rustifys eigene Engine: schlank, mit Anmeldung im Browser, nur für Spotify Premium. Web-Player lässt Spotifys Webseite unsichtbar im Hintergrund laufen, falls die eigene Engine einmal nicht will. Jede hat ihre eigene Anmeldung. Gibt Spotify den Ton für dein Konto nicht an die Rust-Engine heraus, spielt ihn automatisch Spotifys Player im Hintergrund; alles andere bleibt bei Rust."
                  value={wantedEngine ?? running}
                  options={[
                    ['native', 'Rust'],
                    ['web', 'Web-Player']
                  ]}
                  onChange={(chosen) => setWantedEngine(chosen === running ? null : chosen)}
                />
                {wantedEngine && (
                  <div className="setting">
                    <span className="setting-label">Dafür startet die App neu.</span>
                    <span className="setting-actions">
                      <button type="button" className="pill-btn" disabled={restarting} onClick={() => setWantedEngine(null)}>
                        Abbrechen
                      </button>
                      <button
                        type="button"
                        className="primary"
                        disabled={restarting}
                        onClick={() => {
                          setRestarting(true)
                          switchEngine(wantedEngine).catch(() => setRestarting(false))
                        }}
                      >
                        Neu starten
                      </button>
                    </span>
                  </div>
                )}
              </Group>
            </>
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
