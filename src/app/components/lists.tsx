// Shared building blocks for lists of tracks and cards of albums, artists and playlists.

import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import { formatTime, kindOf, type Entity, type Track } from '../../core/protocol'
import { shareUrl, useNav } from '../nav'
import { lookUpLiked, setLiked } from '../likes'
import { cache } from '../cache'
import { aheadOnHover } from '../data'
import { usePlayer } from '../player'
import { useStageSignal } from '../stage/signal'
import { MoreIcon, NoteIcon, PauseIcon, PlayIcon } from './icons'
import { useMenu, type MenuItem } from './Menu'

/** A picture that fades in once it has loaded, instead of popping in. */
export function Art({ src, lazy }: { src: string; lazy?: boolean }) {
  return (
    <img
      className="art"
      src={src}
      alt=""
      loading={lazy ? 'lazy' : undefined}
      draggable={false}
      // Pictures from the cache are complete before the load event could be heard.
      ref={(el) => {
        if (el?.complete) el.dataset.loaded = ''
      }}
      onLoad={(e) => (e.currentTarget.dataset.loaded = '')}
      onError={(e) => (e.currentTarget.dataset.loaded = '')}
    />
  )
}

export function Thumb({ src, round, size }: { src: string | null; round?: boolean; size?: number }) {
  return (
    <span className={`thumb${round ? ' is-round' : ''}`} style={size ? { width: size, height: size } : undefined}>
      {src ? <Art src={src} lazy /> : <NoteIcon size={16} />}
    </span>
  )
}

/** Only the first rows arrive one after the other; rows loaded later are simply there. */
const STAGGER = 14
const stagger = (i: number): CSSProperties | undefined => (i < STAGGER ? ({ '--i': i } as CSSProperties) : undefined)

/**
 * Three bars that move while the track plays: with the bass, the mids and the highs of the music where
 * it can be heard, and by themselves where it cannot.
 */
export function Equalizer({ paused }: { paused?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null)
  useStageSignal((signal) => {
    const el = ref.current
    if (!el) return
    if (signal.live !== 'live' in el.dataset) {
      if (signal.live) el.dataset.live = ''
      else still(el)
    }
    if (!signal.live) return
    const bars = el.children as HTMLCollectionOf<HTMLElement>
    bars[0].style.transform = `scaleY(${0.2 + 0.8 * signal.bass})`
    bars[1].style.transform = `scaleY(${0.2 + 0.8 * signal.mid})`
    bars[2].style.transform = `scaleY(${0.2 + 0.8 * signal.high})`
  }, !paused)
  useEffect(() => {
    if (paused && ref.current) still(ref.current)
  }, [paused])

  return (
    <span ref={ref} className={`equalizer${paused ? ' is-paused' : ''}`} aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  )
}

/** Hands the bars back to their own animation. */
function still(el: HTMLElement): void {
  delete el.dataset.live
  for (const bar of el.children as HTMLCollectionOf<HTMLElement>) bar.style.transform = ''
}

/** What can be done with a track, for the context menu. */
export function useTrackMenu(): (track: Track, play: () => void) => MenuItem[] {
  const { run, notify, library, api } = usePlayer()
  const { open } = useNav()
  // Playlists the user may change; where Spotify did not say, the attempt decides.
  const playlists = library.status === 'ready' ? library.data.filter((item) => item.kind === 'playlist' && item.editable !== false && item.name.trim() !== '') : []
  /**
   * The liked songs and the playlists, ticked where the track already is. Choosing a ticked one takes
   * the track out again; where it is not known, choosing adds.
   */
  const places = (track: Track, liked: boolean | null, held: Record<string, boolean>): MenuItem[] => [
    {
      label: 'Lieblingssongs',
      checked: liked === true || undefined,
      onSelect: () => run(() => setLiked(track.uri, !liked), liked ? 'Aus Lieblingssongs entfernt' : 'Zu Lieblingssongs hinzugefügt')
    },
    ...playlists.map((playlist) =>
      held[playlist.uri]
        ? { label: playlist.name, checked: true, onSelect: () => run((api) => api.playlistRemove(playlist.uri, [{ uri: track.uri }]).then(() => cache.expire(playlist.uri)), `Aus „${playlist.name}“ entfernt`) }
        : { label: playlist.name, onSelect: () => run((api) => api.playlistAdd(playlist.uri, [track.uri]).then(() => cache.expire(playlist.uri)), `Zu „${playlist.name}“ hinzugefügt`) }
    )
  ]
  return (track, play) => [
    { label: 'Abspielen', onSelect: play },
    { label: 'Zur Warteschlange hinzufügen', onSelect: () => run((api) => api.queueAdd(track.uri), 'Zur Warteschlange hinzugefügt') },
    {
      label: 'Playlists',
      submenu: places(track, null, {}),
      submenuLoad: async () => {
        const [liked, held] = await Promise.all([
          lookUpLiked(track.uri),
          api.containing(track.uri, playlists.map((playlist) => playlist.uri)).catch((): Record<string, boolean> => ({}))
        ])
        return places(track, liked, held)
      }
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
            style={stagger(i)}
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
  const { play, pending, state, toggle } = usePlayer()
  const context = state?.contextUri
  return (
    <ul className="cards">
      {items.map((item, i) => {
        // Liked songs play under a different address than the one they are opened with.
        const playable = kindOf(item.uri) !== 'collection'
        const isCurrent = playable && context === item.uri
        const isPlaying = isCurrent && state?.isPlaying === true
        return (
          <li key={item.uri} className={`card${item.kind === 'artist' ? ' is-round' : ''}${isCurrent ? ' is-current' : ''}`} style={stagger(i)}>
            <button type="button" className="card-main" onClick={() => open(item.uri)} {...aheadOnHover(item.uri)}>
              <span className="card-art">{item.image ? <Art src={item.image} lazy /> : <NoteIcon size={36} />}</span>
              <span className="row-title">{item.name}</span>
              <span className="row-sub">{item.subtitle}</span>
            </button>
            {playable && (
              <span className="card-overlay">
                <button type="button" className="card-play" aria-label={isPlaying ? `${item.name} pausieren` : `${item.name} abspielen`} onClick={() => (isCurrent ? toggle() : play({ contextUri: item.uri }))}>
                  {pending === item.uri ? (
                    <span className="spinner" />
                  ) : (
                    <span className="morph" data-on={isPlaying}>
                      <PauseIcon size={20} />
                      <PlayIcon size={20} />
                    </span>
                  )}
                </button>
              </span>
            )}
          </li>
        )
      })}
    </ul>
  )
}

/** A quiet message with a picture, for views that have nothing to list. */
export function Empty({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <span className="empty-mark">{icon}</span>
      <p className="empty-title">{title}</p>
      {children && <p>{children}</p>}
    </div>
  )
}

const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i)

/** Grey shapes where the content is about to be, so loading does not change the layout. */
function Skeleton({ shape }: { shape: 'tracks' | 'cards' | 'page' }) {
  return (
    <div className="skeleton" role="status" aria-label="Lädt">
      {shape === 'page' && (
        <div className="view-header">
          <span className="view-art bone" />
          <div>
            <span className="bone" style={{ width: 60, height: 12 }} />
            <span className="bone" style={{ width: 'min(340px, 40vw)', height: 44 }} />
            <span className="bone" style={{ width: 150, height: 14 }} />
          </div>
        </div>
      )}
      {shape === 'cards' ? (
        <div className="cards">
          {range(6).map((i) => (
            <div key={i} className="card">
              <span className="card-art bone" />
              <span className="bone" style={{ width: '70%', height: 12, marginTop: 4 }} />
              <span className="bone" style={{ width: '40%', height: 10, marginTop: 6 }} />
            </div>
          ))}
        </div>
      ) : (
        <div className="tracks">
          {range(7).map((i) => (
            <div key={i} className="track">
              <span className="thumb bone" />
              <span className="row-text" style={{ gap: 7 }}>
                <span className="bone" style={{ width: `${180 - ((i * 37) % 90)}px`, height: 12 }} />
                <span className="bone" style={{ width: `${110 - ((i * 23) % 50)}px`, height: 10 }} />
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** What stands in for a view that is not there yet: its outline while it loads, or what went wrong and a way to try again. */
export function Loading({ result, shape }: { result: { status: 'loading' } | { status: 'error'; message: string; retry?(): void }; shape?: 'tracks' | 'cards' | 'page' }) {
  return result.status === 'loading' ? (
    shape ? (
      <Skeleton shape={shape} />
    ) : (
      <p className="view-status" role="status">
        <span className="spinner" /> Lädt …
      </p>
    )
  ) : (
    <p className="view-status" role="alert">
      Das hat nicht geklappt: {result.message}{' '}
      {result.retry && (
        <button type="button" className="pill-btn" onClick={result.retry}>
          Nochmal versuchen
        </button>
      )}
    </p>
  )
}
