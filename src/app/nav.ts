// Where the browsing part of the app can be, and how views ask to go somewhere else.

import { createContext, useContext } from 'react'
import { kindOf } from '../core/protocol'

export type Route = { view: 'library' } | { view: 'search' } | { view: 'list'; uri: string } | { view: 'artist'; uri: string }

/** Artists lead to their page, everything else that holds tracks to its track list. */
export function routeForUri(uri: string): Route | null {
  const kind = kindOf(uri)
  if (kind === 'artist') return { view: 'artist', uri }
  if (kind === 'album' || kind === 'playlist' || kind === 'collection') return { view: 'list', uri }
  return null
}

export const sameRoute = (a: Route, b: Route): boolean => a.view === b.view && ('uri' in a ? a.uri : '') === ('uri' in b ? b.uri : '')

export interface Nav {
  route: Route
  go(route: Route): void
  /** Opens the page of an album, playlist or artist. */
  open(uri: string): void
}

export const NavContext = createContext<Nav | null>(null)

export function useNav(): Nav {
  const value = useContext(NavContext)
  if (!value) throw new Error('useNav outside NavContext')
  return value
}

/** Link to share: the address of the item on Spotify's website. */
export const shareUrl = (uri: string): string => 'https://open.spotify.com/' + uri.split(':').slice(1).join('/')
