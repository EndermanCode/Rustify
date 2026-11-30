// The dock at the bottom of every view: current track, transport, position, volume and devices.

import { useEffect, useRef } from 'react'
import { formatTime, nextRepeat, type PlayerState } from '../../core/protocol'
import { usePlayer } from '../player'
import { useStageSignal } from '../stage/signal'
import { ComputerIcon, DevicesIcon, MoonIcon, MuteIcon, NextIcon, NoteIcon, PauseIcon, PhoneIcon, PlayIcon, PrevIcon, RepeatIcon, ShuffleIcon, SpeakerIcon, VolumeIcon, VolumeLowIcon } from './icons'
import { LikeButton } from './LikeButton'
import { useMenu } from './Menu'
import { Slider } from './Slider'

interface Props {
  state: PlayerState
  position: number
  /** Opens the full-screen "now playing" view. */
  onExpand(): void
}

const REPEAT_LABEL = { off: 'Wiederholen: aus', context: 'Wiederholen: alle', track: 'Wiederholen: Titel' } as const

export function Transport({ state, large }: { state: PlayerState; large?: boolean }) {
  const { run, toggle } = usePlayer()
  // A ring round the play button lights up on the beat.
  const halo = useRef<HTMLSpanElement>(null)
  const shown = useRef(0)
  useStageSignal((signal) => {
    const beat = signal.live ? signal.beat : 0
    if (!halo.current || Math.abs(beat - shown.current) < 0.01) return
    shown.current = beat
    halo.current.style.opacity = String(beat * 0.9)
    halo.current.style.transform = `scale(${1 + 0.16 * beat})`
  }, state.isPlaying)
  useEffect(() => {
    if (state.isPlaying || !halo.current) return
    shown.current = 0
    halo.current.style.opacity = '0'
  }, [state.isPlaying])

  return (
    <div className="transport-buttons">
      {large !== false && (
        <button type="button" className={`icon-btn${state.shuffle ? ' is-on' : ''}`} aria-label="Zufallswiedergabe" aria-pressed={state.shuffle} onClick={() => run((api) => api.setShuffle(!state.shuffle))}>
          <ShuffleIcon size={18} />
        </button>
      )}
      <button type="button" className="icon-btn" aria-label="Vorheriger Titel" onClick={() => run((api) => api.previous())}>
        <PrevIcon />
      </button>
      <button type="button" className="icon-btn play-btn" aria-label={state.isPlaying ? 'Pause' : 'Wiedergabe'} onClick={toggle}>
        {/* Both glyphs are there; one melts into the other instead of being swapped. */}
        <span ref={halo} className="play-halo" />
        <span className="morph" data-on={state.isPlaying}>
          <PauseIcon size={22} />
          <PlayIcon size={22} />
        </span>
      </button>
      <button type="button" className="icon-btn" aria-label="Nächster Titel" onClick={() => run((api) => api.next())}>
        <NextIcon />
      </button>
      {large !== false && (
        <button type="button" className={`icon-btn${state.repeat !== 'off' ? ' is-on' : ''}`} aria-label={REPEAT_LABEL[state.repeat]} onClick={() => run((api) => api.setRepeat(nextRepeat(state.repeat)))}>
          <RepeatIcon size={18} />
          {state.repeat === 'track' && <span className="repeat-one">1</span>}
        </button>
      )}
    </div>
  )
}

export function Scrubber({ state, position }: { state: PlayerState; position: number }) {
  const { run } = usePlayer()
  const duration = state.track?.durationMs ?? 0
  return (
    <Slider
      className="scrubber"
      label="Position"
      value={duration > 0 ? position / duration : 0}
      valueText={(v) => formatTime(v * duration)}
      step={duration > 0 ? 5000 / duration : 0.02}
      bubble
      live={state.isPlaying}
      onCommit={(v) => run((api) => api.seek(v * duration))}
    />
  )
}

/** Remembers the volume to return to after muting. */
let beforeMute = 0.6
const VOLUME_SEND_MS = 300

export function Volume({ value }: { value: number }) {
  const { run } = usePlayer()
  const last = useRef(0)
  const set = (v: number): void => run((api) => api.setVolume(v))
  const Icon = value === 0 ? MuteIcon : value < 0.5 ? VolumeLowIcon : VolumeIcon

  return (
    <div className="volume">
      <button
        type="button"
        className="icon-btn is-small"
        aria-label={value === 0 ? 'Ton an' : 'Stumm'}
        onClick={() => {
          if (value > 0) beforeMute = value
          set(value > 0 ? 0 : beforeMute)
        }}
      >
        <Icon size={18} />
      </button>
      <Slider
        label="Lautstärke"
        value={value}
        valueText={(v) => `${Math.round(v * 100)} %`}
        step={0.05}
        wheel
        onCommit={set}
        // Loudness follows the drag, but Spotify is not flooded with every pixel of it.
        onDrag={(v) => {
          const now = Date.now()
          if (now - last.current < VOLUME_SEND_MS) return
          last.current = now
          set(v)
        }}
      />
    </div>
  )
}

const DEVICE_ICON = { computer: ComputerIcon, phone: PhoneIcon, speaker: SpeakerIcon, tv: ComputerIcon, other: SpeakerIcon } as const

function Devices({ state }: { state: PlayerState }) {
  const { run } = usePlayer()
  const menu = useMenu()
  const elsewhere = !state.activeHere
  return (
    <button
      type="button"
      className={`icon-btn${elsewhere ? ' is-on' : ''}`}
      aria-label="Geräte"
      title={elsewhere ? `Läuft auf ${state.activeDevice ?? 'einem anderen Gerät'}` : 'Geräte'}
      onClick={(e) =>
        menu.openFrom(
          e.currentTarget,
          state.devices.map((device) => {
            const Icon = DEVICE_ICON[device.kind]
            return {
              label: device.here ? 'Dieser Computer' : device.name,
              detail: device.active ? 'Spielt gerade' : undefined,
              icon: <Icon size={18} />,
              checked: device.active,
              onSelect: () => !device.active && run((api) => (device.here ? api.takeOver() : api.transferTo(device.id)))
            }
          }),
          { title: 'Wiedergabe auf', grow: 'up' }
        )
      }
    >
      <DevicesIcon size={19} />
    </button>
  )
}

export function TransportBar({ state, position, onExpand }: Props) {
  const { sleep, setSleep } = usePlayer()
  const track = state.track!

  return (
    <footer className="transport material-thick">
      <button type="button" className="transport-track" onClick={onExpand} title="Now Playing öffnen">
        <span className="thumb">{track.cover ? <img key={track.cover} src={track.cover} alt="" draggable={false} /> : <NoteIcon size={16} />}</span>
        <span className="row-text swap-in" key={track.uri}>
          <span className="row-title">{track.name}</span>
          <span className="row-sub">{track.artists}</span>
        </span>
      </button>
      <LikeButton uri={track.uri} />

      <Transport state={state} />

      <div className="transport-progress">
        <span className="time">{formatTime(position)}</span>
        <Scrubber state={state} position={position} />
        <span className="time">{formatTime(track.durationMs)}</span>
      </div>

      <div className="transport-side">
        {sleep.kind !== 'off' && (
          <button type="button" className="icon-btn is-on" aria-label="Sleep-Timer ausschalten" title={sleep.kind === 'track' ? 'Sleep-Timer: bis zum Ende des Titels' : `Sleep-Timer: bis ${new Date(sleep.at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr`} onClick={() => setSleep({ kind: 'off' })}>
            <MoonIcon size={18} />
          </button>
        )}
        {state.volume !== null && <Volume value={state.volume} />}
        {state.devices.length > 0 && <Devices state={state} />}
      </div>
    </footer>
  )
}
