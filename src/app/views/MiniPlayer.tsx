// The whole app in a small always-on-top window: cover, title, transport and position.

import { useEffect, useRef } from 'react'
import { ExpandIcon, NoteIcon } from '../components/icons'
import { Scrubber, Transport } from '../components/TransportBar'
import { usePlayback, useTrack } from '../player'
import { useStageSignal } from '../stage/signal'

export function MiniPlayer({ onRestore }: { onRestore(): void }) {
  const track = useTrack()
  const playing = usePlayback((state) => state?.isPlaying ?? false)
  // The cover nods along with the beat.
  const art = useRef<HTMLSpanElement>(null)
  const shown = useRef(0)
  useStageSignal(
    (signal) => {
      const beat = signal.live ? signal.beat : 0
      if (!art.current || Math.abs(beat - shown.current) < 0.01) return
      shown.current = beat
      art.current.style.transform = `scale(${1 + 0.035 * beat})`
    },
    playing,
    'heard'
  )
  useEffect(() => {
    if (playing || !art.current) return
    shown.current = 0
    art.current.style.transform = ''
  }, [playing])

  return (
    <main className="mini" data-tauri-drag-region>
      <span ref={art} className="mini-art">{track?.cover ? <img key={track.cover} src={track.cover} alt="" decoding="async" draggable={false} /> : <NoteIcon size={28} />}</span>
      <div className="mini-main" data-tauri-drag-region>
        <div className="mini-text swap-in" key={track?.uri ?? ''} data-tauri-drag-region>
          <span className="row-title">{track?.name ?? 'Nichts läuft'}</span>
          <span className="row-sub">{track?.artists ?? 'Wähle im großen Fenster etwas aus.'}</span>
        </div>
        {track && (
          <>
            <Transport large={false} />
            <Scrubber />
          </>
        )}
      </div>
      <button type="button" className="icon-btn is-small mini-restore" aria-label="Großes Fenster" title="Großes Fenster" onClick={onRestore}>
        <ExpandIcon size={16} />
      </button>
    </main>
  )
}
