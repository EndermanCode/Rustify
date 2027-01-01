// The browsing views: search, library, track lists (playlist / album / liked songs) and artist pages.

import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { find } from '../../core/find'
import { hasMore, withoutEntry, withPage } from '../../core/paging'
import { DJ_URI, type ArtistPage, type Track, type TrackList } from '../../core/protocol'
import { engine } from '../../platform/engine'
import { CheckIcon, ChevronDownIcon, CloseIcon, NoteIcon, PauseIcon, PlayIcon, SearchIcon } from '../components/icons'
import { FOCUS_LIST_SEARCH, inFilter, LIBRARY_FILTERS, setLibraryFilter, useLibraryFilter, useSearchText } from '../browse'
import { cache } from '../cache'
import { Art, Cards, Empty, Loading, Thumb, TrackRows } from '../components/lists'
import { likedByArtistContext } from '../../core/liked'
import { useLikedBy } from '../likedSongs'
import { setLiked } from '../likes'
import { Segmented } from '../components/Segmented'
import { notify, play, playerNow, toggle, useContextMark, useEngineData, useIsPending, usePlayerValue } from '../player'

/** What was found for the text in the search field, which is at the top of the sidebar. */
export function SearchView() {
  const text = useSearchText()
  const [query, setQuery] = useState(text.trim())
  // Search as you type, but only once typing pauses.
  useEffect(() => {
    const t = setTimeout(() => setQuery(text.trim()), 400)
    return () => clearTimeout(t)
  }, [text])

  const result = useEngineData(query ? `search:${query}` : null, (api) => api.search(query))

  return (
    <div className="view">
      {!query ? (
        <Empty icon={<SearchIcon size={30} />} title="Wonach möchtest du suchen?">
          Songs, Künstler, Alben und Playlists – tippe links oben einfach los.
        </Empty>
      ) : result.status !== 'ready' ? (
        <Loading result={result} shape="tracks" />
      ) : result.data.tracks.length + result.data.artists.length + result.data.albums.length + result.data.playlists.length === 0 ? (
        <Empty icon={<SearchIcon size={30} />} title={`Nichts gefunden für „${query}“`}>
          Prüfe die Schreibweise oder versuche es mit einem anderen Begriff.
        </Empty>
      ) : (
        <>
          <h1 className="view-title">Ergebnisse für „{query}“</h1>
          {result.data.tracks.length > 0 && (
            <section>
              <h2>Songs</h2>
              <TrackRows tracks={result.data.tracks.slice(0, 8)} onPlay={(track) => play({ contextUri: track.uri })} showAlbum />
            </section>
          )}
          {(['artists', 'albums', 'playlists'] as const).map(
            (group) =>
              result.data[group].length > 0 && (
                <section key={group}>
                  <h2>{group === 'artists' ? 'Künstler' : group === 'albums' ? 'Alben' : 'Playlists'}</h2>
                  <Cards items={result.data[group].slice(0, 12)} />
                </section>
              )
          )}
        </>
      )}
    </div>
  )
}

export function LibraryView() {
  const result = usePlayerValue((data) => data.library)
  const filter = useLibraryFilter()
  const shown = useMemo(() => (result.status === 'ready' ? result.data.filter((item) => inFilter(item, filter)) : []), [result, filter])
  return (
    <div className="view">
      <header className="view-bar">
        <h1 className="view-title">Bibliothek</h1>
        <Segmented pill label="Teil der Bibliothek" value={filter} options={LIBRARY_FILTERS} onChange={setLibraryFilter} />
      </header>
      {result.status !== 'ready' ? (
        <Loading result={result} shape="cards" />
      ) : result.data.length === 0 ? (
        <Empty icon={<NoteIcon size={30} />} title="Deine Bibliothek ist leer">
          Was du bei Spotify speicherst, erscheint hier.
        </Empty>
      ) : shown.length === 0 ? (
        <Empty icon={<NoteIcon size={30} />} title="Hier ist noch nichts">
          In diesem Teil deiner Bibliothek hast du noch nichts gespeichert.
        </Empty>
      ) : (
        // Keyed by the part shown, so that another part starts at its top.
        <Cards key={filter} items={shown} />
      )}
    </div>
  )
}

/** @param tools stands beside the play button, e.g. the field that searches the list */
function Header({ image, round, kicker, title, subtitle, onPlay, pending, playing, tools }: { image: string | null; round?: boolean; kicker: string; title: string; subtitle: string; onPlay?(): void; pending?: boolean; playing?: boolean; tools?: ReactNode }) {
  return (
    <header className="view-header">
      <span className={`view-figure${round ? ' is-round' : ''}`}>
        {/* The picture's own colours, spilled softly onto the surface it lies on. */}
        {image && <img className="art-glow" src={image} alt="" aria-hidden="true" draggable={false} />}
        <span className="view-art">{image ? <Art src={image} /> : <NoteIcon size={56} />}</span>
      </span>
      <div>
        <p className="kicker">{kicker}</p>
        <h1>{title}</h1>
        {subtitle && <p className="view-sub">{subtitle}</p>}
        {(onPlay || tools) && (
          <div className="view-actions">
            {onPlay && (
              <button type="button" className="play-cta" onClick={onPlay}>
                <span className="play-cta-icon">
                  {pending ? (
                    <span className="spinner" />
                  ) : (
                    <span className="morph" data-on={playing === true}>
                      <PauseIcon size={18} />
                      <PlayIcon size={18} />
                    </span>
                  )}
                </span>
                {playing ? 'Pause' : 'Abspielen'}
              </button>
            )}
            {tools}
          </div>
        )}
      </div>
    </header>
  )
}

const KICKER: Record<TrackList['kind'], string> = { album: 'Album', playlist: 'Playlist', collection: 'Playlist', artist: 'Künstler', track: 'Titel' }

/** After a stretch failed to load, it is asked for once more by itself before the user is. */
const MORE_RETRY_MS = 1500

/**
 * Loads the rest of a long list stretch by stretch, shortly before its end scrolls into view. What
 * arrives goes to where the list is kept, so it is still there when the list is opened again.
 * @param all loads every stretch there is, one after the other, without waiting to be scrolled to: a
 *   search through the list has to look at all of it
 */
function useMoreTracks(list: TrackList | null, all = false): { state: 'idle' | 'loading' | 'done' | 'error'; sentinel: RefObject<HTMLDivElement | null>; retry(): void } {
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle')
  const sentinel = useRef<HTMLDivElement>(null)
  const failed = useRef(0)
  const more = list !== null && hasMore(list)

  const load = (): void => {
    if (!list || state === 'loading') return
    const { uri, covered } = list
    setState('loading')
    engine.api.moreTracks(uri, covered).then(
      (page) => {
        failed.current = 0
        // Only if the list is still where it was when this stretch was asked for.
        cache.update<TrackList>(uri, (now) => (now.covered === covered ? withPage(now, page) : now))
        setState('idle')
      },
      () => {
        if (failed.current++ === 0) setTimeout(() => setState('idle'), MORE_RETRY_MS)
        else setState('error')
      }
    )
  }
  const loadRef = useRef(load)
  loadRef.current = load

  useEffect(() => {
    const el = sentinel.current
    if (!el || !more || state !== 'idle') return
    // Measured against the scrolling view itself; against the window, the margin would not reach past the view's edge.
    const observer = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && loadRef.current(), { root: el.closest('.content-scroll'), rootMargin: '1500px' })
    observer.observe(el)
    return () => observer.disconnect()
  }, [more, state, list?.covered])

  useEffect(() => {
    if (all && more && state === 'idle') loadRef.current()
  }, [all, more, state, list?.covered])

  return {
    state: more ? state : 'done',
    sentinel,
    retry() {
      failed.current = 0
      load()
    }
  }
}

/** The field that searches the list being shown. Ctrl+F leads here; Escape empties it, and leaves it once it is empty. */
function ListSearch({ value, onChange, label }: { value: string; onChange(value: string): void; label: string }) {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const focus = (): void => {
      input.current?.focus()
      input.current?.select()
    }
    window.addEventListener(FOCUS_LIST_SEARCH, focus)
    return () => window.removeEventListener(FOCUS_LIST_SEARCH, focus)
  }, [])

  return (
    <label className="search-input list-search">
      <SearchIcon size={16} />
      <input
        ref={input}
        value={value}
        placeholder={label}
        aria-label={label}
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return
          // Handled here: it must not also close what is behind the field.
          e.stopPropagation()
          if (value) onChange('')
          else e.currentTarget.blur()
        }}
      />
      {value && (
        <button
          type="button"
          className="icon-btn is-small"
          aria-label="Suche leeren"
          onClick={() => {
            onChange('')
            input.current?.focus()
          }}
        >
          <CloseIcon size={14} />
        </button>
      )}
    </label>
  )
}

const NO_TRACKS: Track[] = []

export function ListView({ uri }: { uri: string }) {
  const isAlbum = uri.startsWith('spotify:album:')
  const isDj = uri === DJ_URI
  const result = useEngineData(uri, (api) => (isAlbum ? api.album(uri) : api.playlist(uri)))
  // The DJ is a list Spotify will not describe, and can be started all the same: what the library
  // knows about it is enough for that.
  const library = usePlayerValue((data) => (isDj ? data.library : null))
  const dj = result.status === 'error' && library?.status === 'ready' ? library.data.find((item) => item.uri === uri) : undefined
  const list: TrackList | null =
    result.status === 'ready'
      ? result.data
      : isDj && result.status === 'error'
        ? { uri, contextUri: uri, kind: 'playlist', name: dj?.name || 'DJ', subtitle: dj?.subtitle ?? '', image: dj?.image ?? null, tracks: [], total: 0, covered: 0, editable: false }
        : null
  const [query, setQuery] = useState('')
  const searching = query.trim() !== ''
  // A search looks through the whole list, so the rest of it is fetched as soon as one is typed.
  const more = useMoreTracks(list, searching)
  const tracks = list?.tracks ?? NO_TRACKS
  const found = useMemo(() => find(tracks, query), [tracks, query])
  const mark = useContextMark(list?.contextUri ?? null)
  const pending = useIsPending(list?.contextUri ?? null)
  if (!list) return <div className="view">{result.status !== 'ready' && <Loading result={result} shape="page" />}</div>
  const liked = list.kind === 'collection'
  const isCurrent = mark > 0
  // Spotify's own lists that arrive without titles are put together only once they play.
  const live = isDj || (list.kind === 'playlist' && list.editable === false && list.total === 0)
  const canRemove = liked || (list.kind === 'playlist' && list.editable !== false)
  const remove = (track: Track): void => {
    const done = liked ? setLiked(track.uri, false) : engine.api.playlistRemove(list.contextUri, [{ uri: track.uri, uid: track.uid }])
    done.then(
      () => {
        // The entry disappears at once; Spotify's own list no longer has it either.
        cache.update<TrackList>(uri, (now) => withoutEntry(now, track))
        notify(liked ? 'Aus Lieblingssongs entfernt' : `Aus „${list.name}“ entfernt`)
      },
      (err: Error) => notify(err.message)
    )
  }

  return (
    <div className="view">
      <Header
        image={list.image}
        kicker={isDj ? 'DJ' : KICKER[list.kind]}
        title={list.name}
        subtitle={[list.subtitle, live ? '' : `${list.total} Titel`].filter(Boolean).join(' · ')}
        pending={pending}
        playing={mark === 2}
        // The list that is already running is paused and resumed here, not started over.
        onPlay={tracks.length > 0 || live ? () => (isCurrent ? toggle() : play({ contextUri: list.contextUri })) : undefined}
        tools={tracks.length > 0 && <ListSearch value={query} onChange={setQuery} label={isAlbum ? 'Im Album suchen' : 'In der Playlist suchen'} />}
      />
      {live && tracks.length === 0 && (
        <Empty icon={<NoteIcon size={30} />} title={isDj ? 'Dein DJ legt live auf' : 'Diese Liste entsteht beim Abspielen'}>
          Spotify stellt die Titel erst während der Wiedergabe zusammen.
        </Empty>
      )}
      {searching && (
        <p className="view-status list-found" role="status">
          {more.state === 'loading' && <span className="spinner" />}
          {more.state === 'loading' || more.state === 'idle'
            ? `${found.tracks.length} Treffer bisher – der Rest der Liste wird noch durchsucht …`
            : more.state === 'error'
              ? `${found.tracks.length} Treffer in dem Teil der Liste, der geladen werden konnte.`
              : found.tracks.length === 0
                ? `Nichts gefunden für „${query.trim()}“.`
                : found.tracks.length === 1
                  ? 'Ein Treffer'
                  : `${found.tracks.length} Treffer`}
        </p>
      )}
      <TrackRows
        tracks={found.tracks}
        // Only while searching: otherwise every row is at its own place, and saying so again would cost a list of numbers.
        places={searching ? found.places : undefined}
        numbered={isAlbum}
        showAlbum={!isAlbum}
        menuExtra={canRemove ? (track) => [{ label: liked ? 'Aus Lieblingssongs entfernen' : 'Aus dieser Playlist entfernen', onSelect: () => remove(track) }] : undefined}
        onPlay={(track, index) => play({ contextUri: list.contextUri, trackUri: track.uri, trackUid: track.uid, index })} />
      <div ref={more.sentinel} className="view-more">
        {more.state === 'loading' && !searching && (
          <p className="view-status" role="status">
            <span className="spinner" /> Lädt weitere Titel …
          </p>
        )}
        {more.state === 'error' && (
          <p className="view-status">
            Die weiteren Titel konnten nicht geladen werden. „Abspielen“ spielt trotzdem die ganze Liste.{' '}
            <button type="button" className="pill-btn" onClick={more.retry}>
              Nochmal versuchen
            </button>
          </p>
        )}
      </div>
    </div>
  )
}

/**
 * The songs of an artist the user has liked: a line saying how many, which opens to show them. Shown
 * as soon as the first is found while the liked songs are still being looked through.
 */
function LikedByArtist({ artist }: { artist: ArtistPage }) {
  const liked = useLikedBy(artist.uri)
  const [open, setOpen] = useState(false)
  if (!liked || liked.tracks.length === 0) return null
  const { tracks, complete, contextUri } = liked
  const count = tracks.length === 1 ? '1 Song' : `${tracks.length} Songs`
  const own = likedByArtistContext(contextUri, artist.uri)
  const playFrom = (track: Track): void => {
    // Only the artist's liked songs, from this one on. Where Spotify does not know that list, the liked
    // songs as a whole play on from it instead.
    if (!own) return play({ contextUri, trackUri: track.uri, trackUid: track.uid })
    const before = playerNow().state?.track?.uri
    play({ contextUri: own, trackUri: track.uri })
    setTimeout(() => {
      // Nothing has changed at all: Spotify let the request go. Anything else, whatever was asked for since included, is left alone.
      const now = playerNow().state?.track?.uri
      if (now === before && now !== track.uri) play({ contextUri, trackUri: track.uri, trackUid: track.uid })
    }, LIKED_FALLBACK_MS)
  }
  return (
    <section className="artist-liked">
      <button type="button" className="liked-pick" aria-expanded={open} onClick={() => setOpen((now) => !now)}>
        <span className="liked-pick-art">
          <Thumb src={artist.image} round size={56} />
          <span className="liked-badge">
            <CheckIcon size={14} />
          </span>
        </span>
        <span className="row-text">
          <span className="row-title">Lieblingssongs</span>
          <span className="row-sub">
            {complete ? `Du hast ${count} von ${artist.name} geliked` : `${count} von ${artist.name} bisher – suche weiter …`}
          </span>
        </span>
        {!complete && <span className="spinner" role="status" aria-label="Lädt" />}
        <span className="liked-pick-chevron" data-open={open}>
          <ChevronDownIcon size={18} />
        </span>
      </button>
      {open && <TrackRows tracks={tracks} onPlay={playFrom} showAlbum />}
    </section>
  )
}

/** How long the artist's own liked list gets to start before the liked songs as a whole are played instead. */
const LIKED_FALLBACK_MS = 5000

export function ArtistView({ uri }: { uri: string }) {
  const mark = useContextMark(uri)
  const pending = useIsPending(uri)
  const result = useEngineData(uri, (api) => api.artist(uri))
  if (result.status !== 'ready') return <div className="view"><Loading result={result} shape="page" /></div>
  const artist = result.data

  return (
    <div className="view">
      <Header image={artist.image} round kicker="Künstler" title={artist.name} subtitle="" pending={pending} playing={mark === 2} onPlay={() => (playerNow().state?.contextUri === artist.uri ? toggle() : play({ contextUri: artist.uri }))} />
      <LikedByArtist artist={artist} />
      {artist.topTracks.length > 0 && (
        <section>
          <h2>Beliebt</h2>
          {/* Played from the artist, the way Spotify does it: the popular tracks one after the other from the one chosen on. */}
          <TrackRows tracks={artist.topTracks} onPlay={(track) => play({ contextUri: artist.uri, trackUri: track.uri })} showAlbum />
        </section>
      )}
      {artist.albums.length > 0 && (
        <section>
          <h2>Veröffentlichungen</h2>
          <Cards items={artist.albums} />
        </section>
      )}
    </div>
  )
}
