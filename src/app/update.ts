// Newer versions of the app: looking for one, by itself and when asked, and installing it.

import { useCallback, useEffect, useRef, useState } from 'react'
import { engine } from '../platform/engine'
import { usePlayer } from './player'
import { useSettings } from './settings'

const FIRST_CHECK_MS = 8000
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000
/** A search that was asked for shows for at least this long, so its answer does not flash by. */
const SEARCH_SHOWS_MS = 700

export interface Update {
  /** A newer version that is out, whether or not the user put it off. */
  found: string | null
  /** The same, but null once the user said "later"; that holds until the app is started the next time. */
  offered: string | null
  /** How the search the user asked for went; 'idle' until they ask. */
  search: 'idle' | 'searching' | 'current' | 'failed'
  installing: boolean
  /** Looks for a newer version now and reports how it went in `search`. */
  look(): void
  install(): void
  later(): void
}

/** Looks for a newer version of the app shortly after the start, then a few times a day, and when asked. */
export function useUpdate(): Update {
  const { notify } = usePlayer()
  const [found, setFound] = useState<string | null>(null)
  const [search, setSearch] = useState<Update['search']>('idle')
  const [installing, setInstalling] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const dev = useSettings().updateChannel === 'dev'
  const started = useRef(false)
  // Only the answer to the latest question counts; an earlier one may be about the other channel.
  const latest = useRef(0)

  const ask = useCallback(
    (asked: boolean): void => {
      const id = ++latest.current
      // A search still under way is overtaken by this one, and its answer will not count any more.
      setSearch(asked ? 'searching' : (was) => (was === 'searching' ? 'idle' : was))
      const shown = new Promise((done) => setTimeout(done, asked ? SEARCH_SHOWS_MS : 0))
      Promise.all([engine.shell.checkUpdate(dev), shown]).then(
        ([version]) => {
          if (id !== latest.current) return
          setFound(version)
          setSearch(asked && !version ? 'current' : 'idle')
        },
        // Not being able to look is nothing the user needs to hear about, unless they asked.
        () => id === latest.current && setSearch(asked ? 'failed' : 'idle')
      )
    },
    [dev]
  )

  useEffect(() => {
    // The start has more urgent things to do; a change of the channel is answered at once.
    const first = setTimeout(() => ask(false), started.current ? 0 : FIRST_CHECK_MS)
    started.current = true
    const again = setInterval(() => ask(false), CHECK_EVERY_MS)
    return () => {
      latest.current++
      clearTimeout(first)
      clearInterval(again)
    }
  }, [ask])

  return {
    found,
    offered: dismissed ? null : found,
    search,
    installing,
    look: () => ask(true),
    install() {
      if (!found || installing) return
      setInstalling(true)
      // On success the app quits, so only a failure ever comes back.
      engine.shell.installUpdate(found).catch(() => {
        setInstalling(false)
        notify('Das Update konnte nicht installiert werden. Versuche es später noch einmal.')
      })
    },
    later: () => setDismissed(true)
  }
}
