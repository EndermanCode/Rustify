// The Jam, in a panel over the dimmed app: starting one or joining one, and once in one, how to invite
// others, who is there, and the way out.

import { useEffect, useRef, useState } from 'react'
import type { Jam } from '../../core/protocol'
import { joinJam, leaveJam, startJam, useJam, useJamBusy, useJamWatch } from '../jam'
import { notify } from '../player'
import { JamIcon } from './icons'
import { Art } from './lists'

function Members({ jam }: { jam: Jam }) {
  return (
    <ul className="jam-members">
      {jam.members.map((member) => (
        <li key={member.id}>
          <span className="jam-face">{member.image ? <Art src={member.image} /> : member.name.slice(0, 1).toUpperCase()}</span>
          <span className="row-text">
            <span className="row-title">{member.name}</span>
            {member.host && <span className="row-sub">Gastgeber</span>}
          </span>
        </li>
      ))}
    </ul>
  )
}

function InJam({ jam }: { jam: Jam }) {
  const busy = useJamBusy()
  const [codeFailed, setCodeFailed] = useState(false)
  const copy = (): void => void navigator.clipboard.writeText(jam.link).then(() => notify('Einladungslink kopiert'), () => notify('Der Link konnte nicht kopiert werden.'))
  return (
    <>
      <section className="jam-invite">
        {!codeFailed && (
          <span className="jam-code">
            <img src={jam.code} alt="Spotify-Code der Einladung" draggable={false} onError={() => setCodeFailed(true)} />
          </span>
        )}
        <p>{codeFailed ? 'Schick den Link an alle, die mithören sollen.' : 'In der Spotify-App über die Suche scannen – oder den Link schicken.'}</p>
        <button type="button" className="primary" onClick={copy}>
          Einladungslink kopieren
        </button>
      </section>

      <section className="setting-group">
        <h3>{jam.members.length === 1 ? 'Noch allein im Jam' : `${jam.members.length} im Jam`}</h3>
        <div className="setting-list">
          <Members jam={jam} />
        </div>
      </section>

      <div className="jam-end">
        <button type="button" className="pill-btn is-danger" disabled={busy !== null} onClick={() => void leaveJam()}>
          {busy === 'leaving' ? <span className="spinner" /> : jam.mine ? 'Jam für alle beenden' : 'Jam verlassen'}
        </button>
      </div>
    </>
  )
}

function NoJam() {
  const busy = useJamBusy()
  const [link, setLink] = useState('')
  const join = (): void => void joinJam(link).then((joined) => joined && setLink(''))
  return (
    <>
      <section className="jam-intro">
        <span className="setup-mark">
          <JamIcon size={28} />
        </span>
        <p>Hört gemeinsam dieselbe Warteschlange – jeder auf seinem Gerät oder alle an einem.</p>
        <button type="button" className="primary" disabled={busy !== null} onClick={() => void startJam()}>
          {busy === 'starting' ? <span className="spinner" /> : 'Jam starten'}
        </button>
      </section>

      <section className="setting-group">
        <h3>Einem Jam beitreten</h3>
        <form
          className="jam-join"
          onSubmit={(e) => {
            e.preventDefault()
            join()
          }}
        >
          <label className="search-input">
            <input value={link} placeholder="Einladungslink einfügen" aria-label="Einladungslink" spellCheck={false} onChange={(e) => setLink(e.target.value)} />
          </label>
          <button type="submit" className="pill-btn" disabled={busy !== null || link.trim() === ''}>
            {busy === 'joining' ? <span className="spinner" /> : 'Beitreten'}
          </button>
        </form>
      </section>
    </>
  )
}

export function JamPanel({ closing, onClose }: { closing?: boolean; onClose(): void }) {
  const jam = useJam()
  const panel = useRef<HTMLDivElement>(null)
  useJamWatch()

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    panel.current?.focus()
    return () => before?.focus?.()
  }, [])

  return (
    <div className="scrim" data-state={closing ? 'closing' : 'open'} inert={closing} onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={panel} className="modal jam-panel material-thick" role="dialog" aria-modal="true" aria-label="Jam" tabIndex={-1}>
        <header className="modal-header">
          <h2>Jam</h2>
          <button type="button" className="pill-btn" onClick={onClose}>
            Fertig
          </button>
        </header>
        {/* Keyed by which of the two it shows, so that each arrives afresh. */}
        <div className="modal-body" key={jam ? 'in' : 'out'}>
          {jam ? <InJam jam={jam} /> : <NoJam />}
        </div>
      </div>
    </div>
  )
}
