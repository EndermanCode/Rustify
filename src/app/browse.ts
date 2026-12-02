// What the browsing part of the window keeps between its views: what is typed into the search field,
// and which part of the library is shown. Both are in the title bar or the sidebar and in a view at
// the same time, so neither view can own them.

import { useSyncExternalStore } from 'react'
import type { Entity } from '../core/protocol'
import { createStore } from '../core/store'

export type LibraryFilter = 'all' | 'playlists' | 'albums' | 'artists'

export const LIBRARY_FILTERS: readonly (readonly [LibraryFilter, string])[] = [
  ['all', 'Alle'],
  ['playlists', 'Playlists'],
  ['albums', 'Alben'],
  ['artists', 'Künstler']
]

const store = createStore({ search: '', filter: 'all' as LibraryFilter })

export const useSearchText = (): string => useSyncExternalStore(store.subscribe, () => store.get().search)
export const setSearchText = (search: string): void => store.set({ search })

export const useLibraryFilter = (): LibraryFilter => useSyncExternalStore(store.subscribe, () => store.get().filter)
export const setLibraryFilter = (filter: LibraryFilter): void => store.set({ filter })

/** Sent to the window to put the cursor into the search field, or into the field that searches the open list. */
export const FOCUS_SEARCH = 'rustify:focus-search'
export const FOCUS_LIST_SEARCH = 'rustify:focus-list-search'

/** Whether an entry of the library belongs to the part being shown. The liked songs count as a playlist. */
export const inFilter = (item: Entity, filter: LibraryFilter): boolean =>
  filter === 'all' || (filter === 'playlists' ? item.kind === 'playlist' || item.kind === 'collection' : filter === 'albums' ? item.kind === 'album' : item.kind === 'artist')
