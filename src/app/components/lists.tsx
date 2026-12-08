// Shared building blocks for lists of tracks and cards of albums, artists and playlists.

import { Fragment, memo, useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode, type SyntheticEvent } from 'react'
import { formatTime, kindOf, type Entity, type Track } from '../../core/protocol'
import { keyed } from '../../core/share'
import { engine } from '../../platform/engine'
import { shareUrl, useNav } from '../nav'
import { lookUpLiked, setLiked } from '../likes'
import { cache } from '../cache'
import { aheadOnHover } from '../data'
import { notify, play, playerNow, run, toggle, useContextMark, useIsPending, usePlayMark } from '../player'
import { pressTrackRow } from '../queueDrag'
import { MoreIcon, NoteIcon, PauseIcon, PlayIcon } from './icons'
import { useMenu, type MenuItem } from './Menu'

// Pictures from the cache are complete before the load event could be heard.
const markIfLoaded = (el: HTMLImageElement | null): void => {
  if (el?.complete) el.dataset.loaded = ''
}
const markLoaded = (e: SyntheticEvent<HTMLImageElement>): void => {
  e.currentTarget.dataset.loaded = ''
}

/** A picture that fades in once it has loaded, instead of popping in. */
export function Art({ src, lazy }: { src: string; lazy?: boolean }) {
  // Decoded off the main thread: a screenful of covers must not hold up scrolling.
  return <img className="art" src={src} alt="" loading={lazy ? 'lazy' : undefined} decoding="async" draggable={false} ref={markIfLoaded} onLoad={markLoaded} onError={markLoaded} />
}

/**
 * The picture for a small slot such as a row: the small version where there is one. On a screen that
 * packs more than about one and a half pixels into each, the small one would look soft, so the large
 * one stays.
 */
export const smallArt = (large: string | null, small: string | undefined): string | null => (small && devicePixelRatio <= 1.6 ? small : large)

export function Thumb({ src, round, size }: { src: string | null; round?: boolean; size?: number }) {
  return (
    <span className={`thumb${round ? ' is-round' : ''}`} style={size ? { width: size, height: size } : undefined}>
      {src ? <Art src={src} lazy /> : <NoteIcon size={16} />}
    </span>
  )
}

/** Only the first rows arrive one after the other; rows loaded later are simply there. */
const STAGGER = 14
/** Rows up to this one fade in at all: about what a window shows. The rest of a long list is not animated row by row. */
const ARRIVING = 30
const stagger = (i: number): CSSProperties | undefined => (i < STAGGER ? ({ '--i': i } as CSSProperties) : undefined)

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

/** What can be done with a track, for the context menu. The same function every time, so handing it on costs nothing. */
export function useTrackMenu(): (track: Track, play: () => void) => MenuItem[] {
  const { open } = useNav()
  return useCallback(
    (track, play) => {
      // Looked up when a menu is asked for, not kept up to date by every row that could open one.
      const { library } = playerNow()
      // Playlists the user may change; where Spotify did not say, the attempt decides.
      const playlists = library.status === 'ready' ? library.data.filter((item) => item.kind === 'playlist' && item.editable !== false && item.name.trim() !== '') : []
      /**
       * The liked songs and the playlists, ticked where the track already is. Choosing a ticked one takes
       * the track out again; where it is not known, choosing adds.
       */
      const places = (liked: boolean | null, held: Record<string, boolean>): MenuItem[] => [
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
      return [
        { label: 'Abspielen', onSelect: play },
        { label: 'Zur Warteschlange hinzufügen', onSelect: () => run((api) => api.queueAdd(track.uri), 'Zur Warteschlange hinzugefügt') },
        {
          label: 'Playlists',
          submenu: places(null, {}),
          submenuLoad: async () => {
            const [liked, held] = await Promise.all([
              lookUpLiked(track.uri),
              engine.api.containing(track.uri, playlists.map((playlist) => playlist.uri)).catch((): Record<string, boolean> => ({}))
            ])
            return places(liked, held)
          }
        },
        { label: 'Zum Album', disabled: !track.albumUri, onSelect: () => track.albumUri && open(track.albumUri) },
        { label: 'Zum Künstler', disabled: !track.artistUri, onSelect: () => track.artistUri && open(track.artistUri) },
        {
          label: 'Link kopieren',
          onSelect: () => void navigator.clipboard.writeText(shareUrl(track.uri)).then(() => notify('Link kopiert'), () => notify('Der Link konnte nicht kopiert werden.'))
        }
      ]
    },
    [open]
  )
}

/**
 * The artists of a track, each leading to its page, and the album likewise. Plain text where Spotify
 * named no page to go to.
 */
function ArtistLinks({ track }: { track: Track }) {
  const { open } = useNav()
  const artists = track.artistList ?? (track.artistUri ? [{ name: track.artists, uri: track.artistUri }] : null)
  if (!artists) return <>{track.artists}</>
  return artists.map((artist, i) => (
    <Fragment key={i}>
      {i > 0 && ', '}
      {artist.uri ? <PageLink uri={artist.uri} label={`Zu ${artist.name}`} text={artist.name} open={open} /> : artist.name}
    </Fragment>
  ))
}

function PageLink({ uri, label, text, open }: { uri: string; label: string; text: string; open(uri: string): void }) {
  return (
    // A double click on a row plays it; one on a name in it must not.
    <button type="button" className="row-link" title={label} onClick={() => open(uri)} onDoubleClick={(e) => e.stopPropagation()} {...aheadOnHover(uri)}>
      {text}
    </button>
  )
}

interface TrackRowsProps {
  tracks: Track[]
  /** Called when a row is activated; the caller decides in which context the track plays. */
  onPlay(track: Track, index: number): void
  showAlbum?: boolean
  numbered?: boolean
  /** Further menu entries for a row, e.g. removing it from the list being shown. */
  menuExtra?(track: Track, index: number): MenuItem[]
  /**
   * Where each row is in the list it comes from, if the rows are only some of it, as after a search.
   * It is the number a row shows, and the index `onPlay` and `menuExtra` are given.
   */
  places?: number[]
}

interface TrackRowProps {
  track: Track
  /** Which row this is of the ones shown. */
  index: number
  /** Where the track is in its list. */
  place: number
  showAlbum?: boolean
  numbered?: boolean
  onPlay(index: number): void
  menuOf(index: number): MenuItem[]
}

/**
 * One row of a track list. It finds out by itself whether it is the track playing, so that a change
 * of track draws two rows again and not the whole list; for that, what it is handed has to stay the same.
 */
const TrackRow = memo(function TrackRow({ track, index, place, showAlbum, numbered, onPlay, menuOf }: TrackRowProps) {
  const menu = useMenu()
  const { open } = useNav()
  const mark = usePlayMark(track.uri)
  const isPending = useIsPending(track.uri)
  const isCurrent = mark > 0
  const isPlaying = mark === 2
  return (
    <li
      className={`track${isCurrent ? ' is-playing' : ''}${isPending ? ' is-pending' : ''}`}
      style={stagger(index)}
      data-in={index < ARRIVING ? '' : undefined}
      onDoubleClick={() => !isCurrent && onPlay(index)}
      onContextMenu={(e) => menu.openAt(e, menuOf(index))}
      // Dragged onto the queue, the track goes in there.
      onPointerDown={(e) => pressTrackRow(e, track)}
    >
      <button type="button" className="track-lead" aria-label={isPlaying ? `${track.name} pausieren` : `${track.name} abspielen`} onClick={() => (isCurrent ? toggle() : onPlay(index))} onDoubleClick={(e) => e.stopPropagation()}>
        {numbered ? <span className="track-number">{place + 1}</span> : <Thumb src={smallArt(track.cover, track.thumb)} />}
        <span className="track-state">{isPending ? <span className="spinner" /> : isCurrent ? <Equalizer paused={!isPlaying} /> : <PlayIcon size={16} />}</span>
      </button>
      <span className="row-text">
        <span className="row-title">{track.name}</span>
        <span className="row-sub">
          <ArtistLinks track={track} />
        </span>
      </span>
      {showAlbum && <span className="track-album">{track.albumUri && track.album ? <PageLink uri={track.albumUri} label={`Zum Album ${track.album}`} text={track.album} open={open} /> : track.album}</span>}
      <span className="track-time">{formatTime(track.durationMs)}</span>
      <button type="button" className="icon-btn is-small track-more" aria-label={`Mehr zu ${track.name}`} onClick={(e) => menu.openFrom(e.currentTarget, menuOf(index))}>
        <MoreIcon size={18} />
      </button>
    </li>
  )
})

export function TrackRows({ tracks, onPlay, showAlbum, numbered, menuExtra, places }: TrackRowsProps) {
  const trackMenu = useTrackMenu()
  // The rows are handed functions that never change and that look up here what is current.
  const latest = useRef({ tracks, onPlay, menuExtra, trackMenu, places })
  latest.current = { tracks, onPlay, menuExtra, trackMenu, places }
  const playAt = useCallback((index: number): void => {
    const now = latest.current
    now.onPlay(now.tracks[index], now.places?.[index] ?? index)
  }, [])
  const menuAt = useCallback((index: number): MenuItem[] => {
    const now = latest.current
    const track = now.tracks[index]
    const place = now.places?.[index] ?? index
    return [...now.trackMenu(track, () => now.onPlay(track, place)), ...(now.menuExtra?.(track, place) ?? [])]
  }, [])

  return (
    <div className={`track-list${showAlbum ? ' has-album' : ''}`}>
      <ol className="tracks">
        {keyed(tracks).map(([key, track], i) => (
          <TrackRow key={key} track={track} index={i} place={places?.[i] ?? i} showAlbum={showAlbum} numbered={numbered} onPlay={playAt} menuOf={menuAt} />
        ))}
      </ol>
    </div>
  )
}

const Card = memo(function Card({ item, index }: { item: Entity; index: number }) {
  const { open } = useNav()
  // Liked songs play under a different address than the one they are opened with.
  const playable = kindOf(item.uri) !== 'collection'
  const mark = useContextMark(playable ? item.uri : null)
  const isPending = useIsPending(playable ? item.uri : null)
  const isCurrent = mark > 0
  const isPlaying = mark === 2
  const image = item.image
  return (
    <li className={`card${item.kind === 'artist' ? ' is-round' : ''}${isCurrent ? ' is-current' : ''}`} style={stagger(index)} data-in={index < ARRIVING ? '' : undefined}>
      <button type="button" className="card-main" onClick={() => open(item.uri)} {...aheadOnHover(item.uri)}>
        <span className="card-art">{image ? <Art src={image} lazy /> : <NoteIcon size={36} />}</span>
        <span className="row-title">{item.name}</span>
        <span className="row-sub">{item.subtitle}</span>
      </button>
      {playable && (
        <span className="card-overlay">
          <button type="button" className="card-play" aria-label={isPlaying ? `${item.name} pausieren` : `${item.name} abspielen`} onClick={() => (isCurrent ? toggle() : play({ contextUri: item.uri }))}>
            {isPending ? (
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
})

/** A long row of cards is put up this many at a time, the next lot shortly before the end comes into view. */
const CARDS_AT_ONCE = 60

export function Cards({ items }: { items: Entity[] }) {
  const [shown, setShown] = useState(CARDS_AT_ONCE)
  const more = useRef<HTMLLIElement>(null)
  const rest = items.length > shown
  useEffect(() => {
    const el = more.current
    if (!el || !rest) return
    const observer = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setShown((n) => n + CARDS_AT_ONCE), { root: el.closest('.content-scroll'), rootMargin: '900px' })
    observer.observe(el)
    return () => observer.disconnect()
  }, [rest, shown])

  return (
    <ul className="cards">
      {items.slice(0, shown).map((item, i) => (
        <Card key={item.uri} item={item} index={i} />
      ))}
      {rest && <li ref={more} className="cards-more" aria-hidden="true" />}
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
