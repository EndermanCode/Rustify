// The Jam this account is in, for everything that shows it: the button in the dock and the panel.

import { useEffect, useSyncExternalStore } from 'react'
import { readInvite } from '../core/jam'
import type { Jam } from '../core/protocol'
import { createStore } from '../core/store'
import { engine } from '../platform/engine'
import { fail, notify } from './playerStore'
import { everyVisible } from './visible'

interface JamData {
  jam: Jam | null
  /** What is being done about it right now, so that it is not asked for twice. */
  busy: 'starting' | 'joining' | 'leaving' | null
}

const store = createStore<JamData>({ jam: null, busy: null })

export const useJam = (): Jam | null => useSyncExternalStore(store.subscribe, () => store.get().jam)
export const useJamBusy = (): JamData['busy'] => useSyncExternalStore(store.subscribe, () => store.get().busy)

/** Who is in a Jam is asked for this often while it is being shown; people come and go. */
const LOOK_EVERY_MS = 5000

/** Keeps a Jam the same object while nothing about it changed, so that showing it costs nothing. */
function take(jam: Jam | null): void {
  const before = store.get().jam
  if (JSON.stringify(before) !== JSON.stringify(jam)) store.set({ jam })
}

/** Asks Spotify whether there is a Jam. A failure is nothing to tell anyone: the question is asked again. */
export function lookForJam(): void {
  if (store.get().busy) return
  engine.api.jam().then(
    (jam) => {
      if (store.get().busy) return
      if (store.get().jam && !jam) notify('Der Jam ist beendet.')
      take(jam)
    },
    () => {}
  )
}

/** Follows who is in the Jam for as long as whoever calls this is shown. */
export function useJamWatch(): void {
  const inJam = useJam() !== null
  useEffect(() => {
    lookForJam()
    return inJam ? everyVisible(LOOK_EVERY_MS, lookForJam) : undefined
  }, [inJam])
}

async function during(busy: NonNullable<JamData['busy']>, work: () => Promise<Jam | null>): Promise<boolean> {
  if (store.get().busy) return false
  store.set({ busy })
  try {
    const jam = await work()
    store.set({ jam, busy: null })
    return true
  } catch (err) {
    store.set({ busy: null })
    fail(err instanceof Error ? err.message : String(err))
    return false
  }
}

export const startJam = (): Promise<boolean> => during('starting', () => engine.api.jamStart())

/** Joins the Jam a pasted invitation leads to. Says whether that worked; if not, why is shown. */
export function joinJam(pasted: string): Promise<boolean> {
  const invite = readInvite(pasted)
  if (!invite) {
    fail('Das ist keine Einladung in einen Jam. Füge den Link ein, den du bekommen hast.')
    return Promise.resolve(false)
  }
  return during('joining', async () => engine.api.jamJoin('token' in invite ? invite.token : await engine.shell.jamInvitation(invite.short)))
}

export function leaveJam(): Promise<boolean> {
  const mine = store.get().jam?.mine
  return during('leaving', async () => {
    await engine.api.jamLeave()
    notify(mine ? 'Jam beendet' : 'Jam verlassen')
    return null
  })
}
