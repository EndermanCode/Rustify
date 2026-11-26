// Shared building blocks for lists of tracks and cards of albums, artists and playlists.

import { formatTime, type Entity, type Track } from '../../core/protocol'
import { shareUrl, useNav } from '../nav'
import { usePlayer } from '../player'
import { MoreIcon, NoteIcon, PlayIcon } from './icons'
import { useMenu, type MenuItem } from './Menu'

export function Thumb({ src, round, size }: { src: string | null; round?: boolean; size?: number }) {
  return (
    <span className={`thumb${round ? ' is-round' : ''}`} style={size ? { width: size, height: size } : undefined}>
      {src ? <img src={src} alt="" loading="lazy" draggable={false} /> : <NoteIcon size={16} />}
    </span>
  )
}

/** Three bars that move while the track plays. */
export function Equalizer({ paused }: { paused?: boolean }) {
  return (
    <span className={`equalizer${paused ? ' is-paused' : ''}`} aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  )
}

/** What can be done with a track, for the context menu. */
export function useTrackMenu(): (track: Track, play: () => void) => MenuItem[] {
  const { run, notify, library } = usePlayer()
  const { open } = useNav()
  // Playlists the user may change; where Spotify did not say, the attempt decides.
  const playlists = library.status === 'ready' ? library.data.filter((item) => item.kind === 'playlist' && item.editable !== false) : []
  return (track, play) => [
    { label: 'Abspielen', onSelect: play },
    { label: 'Zur Warteschlange hinzufügen', onSelect: () => run((api) => api.queueAdd(track.uri), 'Zur Warteschlange hinzugefügt') },
    {
      label: 'Zu Playlist hinzufügen',
      submenu: [
        { label: 'Lieblingssongs', onSelect: () => run((api) => api.likedAdd([track.uri]), 'Zu Lieblingssongs hinzugefügt') },
        ...playlists.map((playlist) => ({
          label: playlist.name,
          onSelect: () => run((api) => api.playlistAdd(playlist.uri, [track.uri]), `Zu „${playlist.name}“ hinzugefügt`)
        }))
      ]
    },
    { label: 'Zum Album', disabled: !track.albumUri, onSelect: () => track.albumUri && open(track.albumUri) },
    { label: 'Zum Künstler', disabled: !track.artistUri, onSelect: () => track.artistUri && open(track.artistUri) },
    {
      label: 'Link kopieren',
      onSelect: () => void navigator.clipboard.writeText(shareUrl(track.uri)).then(() => notify('Link kopiert'), () => notify('Der Link konnte nicht kopiert werden.'))
    }
  ]
}

interface TrackRowsProps {
  tracks: Track[]
  /** Called when a row is activated; the caller decides in which context the track plays. */
  onPlay(track: Track, index: number): void
  showAlbum?: boolean
  numbered?: boolean
  /** Further menu entries for a row, e.g. removing it from the list being shown. */
  menuExtra?(track: Track, index: number): MenuItem[]
}

export function TrackRows({ tracks, onPlay, showAlbum, numbered, menuExtra }: TrackRowsProps) {
  const { state, pending, toggle } = usePlayer()
  const menu = useMenu()
  const trackMenu = useTrackMenu()
  const playing = state?.track?.uri

  return (
    <ol className={`tracks${showAlbum ? ' has-album' : ''}`}>
      {tracks.map((track, i) => {
        const isCurrent = track.uri === playing
        const isPending = track.uri === pending
        const play = (): void => (isCurrent ? toggle() : onPlay(track, i))
        const items = (): MenuItem[] => [...trackMenu(track, () => onPlay(track, i)), ...(menuExtra?.(track, i) ?? [])]
        return (
          <li
            key={`${track.uid ?? track.uri}-${i}`}
            className={`track${isCurrent ? ' is-playing' : ''}${isPending ? ' is-pending' : ''}`}
            onDoubleClick={() => !isCurrent && onPlay(track, i)}
            onContextMenu={(e) => menu.openAt(e, items())}
          >
            <button type="button" className="track-lead" aria-label={isCurrent && state?.isPlaying ? `${track.name} pausieren` : `${track.name} abspielen`} onClick={play} onDoubleClick={(e) => e.stopPropagation()}>
              {numbered ? <span className="track-number">{i + 1}</span> : <Thumb src={track.cover} />}
              <span className="track-state">{isPending ? <span className="spinner" /> : isCurrent ? <Equalizer paused={!state?.isPlaying} /> : <PlayIcon size={16} />}</span>
            </button>
            <span className="row-text">
              <span className="row-title">{track.name}</span>
              <span className="row-sub">{track.artists}</span>
            </span>
            {showAlbum && <span className="track-album">{track.album}</span>}
            <span className="track-time">{formatTime(track.durationMs)}</span>
            <button type="button" className="icon-btn is-small track-more" aria-label={`Mehr zu ${track.name}`} onClick={(e) => menu.openFrom(e.currentTarget, items())}>
              <MoreIcon size={18} />
            </button>
          </li>
        )
      })}
    </ol>
  )
}

export function Cards({ items }: { items: Entity[] }) {
  const { open } = useNav()
  return (
    <ul className="cards">
      {items.map((item) => (
        <li key={item.uri}>
          <button type="button" className="card" onClick={() => open(item.uri)}>
            <span className={`card-art${item.kind === 'artist' ? ' is-round' : ''}`}>{item.image ? <img src={item.image} alt="" loading="lazy" draggable={false} /> : <NoteIcon size={36} />}</span>
            <span className="row-title">{item.name}</span>
            <span className="row-sub">{item.subtitle}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

export function Loading({ result }: { result: { status: 'loading' } | { status: 'error'; message: string } }) {
  return result.status === 'loading' ? (
    <p className="view-status" role="status">
      <span className="spinner" /> Lädt …
    </p>
  ) : (
    <p className="view-status" role="alert">
      Das hat nicht geklappt: {result.message}
    </p>
  )
}
