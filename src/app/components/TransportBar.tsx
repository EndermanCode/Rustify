// The dock at the bottom of every view: current track, transport, position, volume and devices.

import { useEffect, useRef } from 'react'
import { formatTime, nextRepeat } from '../../core/protocol'
import { playerNow, run, setSleep, toggle, usePlayback, usePlayerValue, usePositionOf, useTrack } from '../player'
import { useStageSignal } from '../stage/signal'
import { ComputerIcon, DevicesIcon, MoonIcon, MuteIcon, NextIcon, NoteIcon, PauseIcon, PhoneIcon, PlayIcon, PrevIcon, RepeatIcon, ShuffleIcon, SpeakerIcon, VolumeIcon, VolumeLowIcon } from './icons'
import { LikeButton } from './LikeButton'
import { smallArt } from './lists'
import { useMenu } from './Menu'
import { Slider } from './Slider'

const REPEAT_LABEL = { off: 'Wiederholen: aus', context: 'Wiederholen: alle', track: 'Wiederholen: Titel' } as const

export function Transport({ large }: { large?: boolean }) {
  const isPlaying = usePlayback((state) => state?.isPlaying ?? false)
  const shuffle = usePlayback((state) => state?.shuffle ?? false)
  const repeat = usePlayback((state) => state?.repeat ?? 'off')
  // A ring round the play button lights up on the beat.
  const halo = useRef<HTMLSpanElement>(null)
  const shown = useRef(0)
  useStageSignal(
    (signal) => {
      const beat = signal.live ? signal.beat : 0
      if (!halo.current || Math.abs(beat - shown.current) < 0.01) return
      shown.current = beat
      halo.current.style.opacity = String(beat * 0.9)
      halo.current.style.transform = `scale(${1 + 0.16 * beat})`
    },
    isPlaying,
    'heard'
  )
  useEffect(() => {
    if (isPlaying || !halo.current) return
    shown.current = 0
    halo.current.style.opacity = '0'
  }, [isPlaying])

  return (
    <div className="transport-buttons">
      {large !== false && (
        <button type="button" className={`icon-btn${shuffle ? ' is-on' : ''}`} aria-label="Zufallswiedergabe" aria-pressed={shuffle} onClick={() => run((api) => api.setShuffle(!shuffle))}>
          <ShuffleIcon size={18} />
        </button>
      )}
      <button type="button" className="icon-btn" aria-label="Vorheriger Titel" onClick={() => run((api) => api.previous())}>
        <PrevIcon />
      </button>
      <button type="button" className="icon-btn play-btn" aria-label={isPlaying ? 'Pause' : 'Wiedergabe'} onClick={toggle}>
        {/* Both glyphs are there; one melts into the other instead of being swapped. */}
        <span ref={halo} className="play-halo" />
        <span className="morph" data-on={isPlaying}>
          <PauseIcon size={22} />
          <PlayIcon size={22} />
        </span>
      </button>
      <button type="button" className="icon-btn" aria-label="Nächster Titel" onClick={() => run((api) => api.next())}>
        <NextIcon />
      </button>
      {large !== false && (
        <button type="button" className={`icon-btn${repeat !== 'off' ? ' is-on' : ''}`} aria-label={REPEAT_LABEL[repeat]} onClick={() => run((api) => api.setRepeat(nextRepeat(repeat)))}>
          <RepeatIcon size={18} />
          {repeat === 'track' && <span className="repeat-one">1</span>}
        </button>
      )}
    </div>
  )
}

/** The position slider. It follows the position by itself, a few times a second while something plays. */
export function Scrubber() {
  const duration = usePlayback((state) => state?.track?.durationMs ?? 0)
  const isPlaying = usePlayback((state) => state?.isPlaying ?? false)
  const position = usePositionOf((ms) => ms)
  return (
    <Slider
      className="scrubber"
      label="Position"
      value={duration > 0 ? position / duration : 0}
      valueText={(v) => formatTime(v * duration)}
      step={duration > 0 ? 5000 / duration : 0.02}
      bubble
      live={isPlaying}
      onCommit={(v) => run((api) => api.seek(v * duration))}
    />
  )
}

/** How far into the track playback is, as text. It changes once a second, and is drawn again only then. */
function Elapsed() {
  const seconds = usePositionOf((ms) => Math.floor(ms / 1000))
  return <span className="time">{formatTime(seconds * 1000)}</span>
}

/** Remembers the volume to return to after muting. */
let beforeMute = 0.6
const VOLUME_SEND_MS = 300

export function Volume({ value }: { value: number }) {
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

function Devices() {
  const menu = useMenu()
  const elsewhere = usePlayback((state) => state?.activeHere === false)
  const activeDevice = usePlayback((state) => state?.activeDevice ?? null)
  return (
    <button
      type="button"
      className={`icon-btn${elsewhere ? ' is-on' : ''}`}
      aria-label="Geräte"
      title={elsewhere ? `Läuft auf ${activeDevice ?? 'einem anderen Gerät'}` : 'Geräte'}
      onClick={(e) =>
        menu.openFrom(
          e.currentTarget,
          // The devices as they are at the click, not as they were when this was last drawn.
          (playerNow().state?.devices ?? []).map((device) => {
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

/** @param onExpand opens the full-screen "now playing" view */
export function TransportBar({ onExpand }: { onExpand(): void }) {
  const sleep = usePlayerValue((data) => data.sleep)
  const track = useTrack()
  const volume = usePlayback((state) => state?.volume ?? null)
  const hasDevices = usePlayback((state) => (state?.devices.length ?? 0) > 0)
  if (!track) return null

  return (
    <footer className="transport material-thick">
      <button type="button" className="transport-track" onClick={onExpand} title="Now Playing öffnen">
        <span className="thumb">{track.cover ? <img key={track.cover} src={smallArt(track.cover, track.thumb)!} alt="" decoding="async" draggable={false} /> : <NoteIcon size={16} />}</span>
        <span className="row-text swap-in" key={track.uri}>
          <span className="row-title">{track.name}</span>
          <span className="row-sub">{track.artists}</span>
        </span>
      </button>
      <LikeButton uri={track.uri} />

      <Transport />

      <div className="transport-progress">
        <Elapsed />
        <Scrubber />
        <span className="time">{formatTime(track.durationMs)}</span>
      </div>

      <div className="transport-side">
        {sleep.kind !== 'off' && (
          <button type="button" className="icon-btn is-on" aria-label="Sleep-Timer ausschalten" title={sleep.kind === 'track' ? 'Sleep-Timer: bis zum Ende des Titels' : `Sleep-Timer: bis ${new Date(sleep.at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr`} onClick={() => setSleep({ kind: 'off' })}>
            <MoonIcon size={18} />
          </button>
        )}
        {volume !== null && <Volume value={volume} />}
        {hasDevices && <Devices />}
      </div>
    </footer>
  )
}
