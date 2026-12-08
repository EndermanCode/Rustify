// Dragging in the queue: an entry to another place in it, or a track from a list into it.
//
// Built on pointer events rather than the browser's own drag and drop: in the app's window on Windows
// the shell takes drags for itself (to receive dropped files), and the browser's version would show
// a picture of the row that cannot be styled anyway. While a drag is on, the entries of the queue
// below the pointer move aside to show where it will land; a copy of the row follows the pointer.

import { useEffect, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import type { Track } from '../core/protocol'
import { insertIntoQueue, moveInQueue } from './player'

/** What a list of the queue shows while something is dragged over it. */
export interface DropView {
  kind: 'move' | 'insert'
  /** Index of the entry being moved; -1 when a track comes in from elsewhere. */
  from: number
  /** Where it would land, counted in the list without the one being moved. */
  to: number
  /** Height of one row: how far the others move aside. */
  rowHeight: number
}

interface Zone {
  list: HTMLElement
  /** What scrolls the list: the list itself, or the panel it is in. */
  scroller: HTMLElement
  show(view: DropView | null): void
}

interface Drag {
  kind: 'move' | 'insert'
  track: Track
  from: number
  /** For a move, the list it started in; it is the only place it can go. */
  home: Zone | null
  ghost: HTMLElement
  /** Where in the ghost the pointer holds it. */
  grip: { x: number; y: number }
  rowHeight: number
  /** Its width away from any list. */
  width: number
  x: number
  y: number
  zone: Zone | null
  to: number | null
  frame: number
}

const zones = new Map<HTMLElement, Zone>()
/** How far the pointer has to travel before a press becomes a drag. */
const THRESHOLD_PX = 6
/** Near the top or bottom edge of a list it scrolls, faster the nearer. */
const EDGE_PX = 56
const MAX_SCROLL_PX = 14
const LAND_MS = 180
const FALLBACK_ROW_PX = 56

let drag: Drag | null = null

// Whether a drag is on, and of what kind, for whatever wants to look different meanwhile.
let dragging: Drag['kind'] | null = null
const listeners = new Set<() => void>()
function setDragging(kind: Drag['kind'] | null): void {
  if (dragging === kind) return
  dragging = kind
  for (const listener of [...listeners]) listener()
}
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export const useDragging = (): Drag['kind'] | null => useSyncExternalStore(subscribe, () => dragging)

/**
 * Makes the list in `ref` a place entries can be moved within and tracks dropped into. Gives what it
 * is to show while that happens.
 * @param scroller selector of what scrolls the list, if not the list itself
 */
export function useDropZone(ref: RefObject<HTMLElement | null>, scroller?: string): DropView | null {
  const [view, setView] = useState<DropView | null>(null)
  useEffect(() => {
    const list = ref.current
    if (!list) return
    const zone: Zone = { list, scroller: (scroller && list.closest<HTMLElement>(scroller)) || list, show: setView }
    zones.set(list, zone)
    return () => {
      zones.delete(list)
      if (drag?.zone === zone) drag.zone = null
      if (drag?.home === zone) cancel()
    }
  }, [ref, scroller])
  return view
}

/** How far the row at `index` moves aside while `view` is shown, in pixels. */
export function shiftOf(view: DropView | null, index: number): number {
  if (!view) return 0
  if (view.kind === 'insert') return index >= view.to ? view.rowHeight : 0
  if (index === view.from) return (view.to - view.from) * view.rowHeight
  const without = index < view.from ? index : index - 1
  const final = without >= view.to ? without + 1 : without
  return (final - index) * view.rowHeight
}

/** The top of the row at `index` on the screen, as it is laid out, whatever it is moved by. */
function rowTop(zone: Zone, row: HTMLElement): number {
  const { list } = zone
  return list.getBoundingClientRect().top + list.clientTop + row.offsetTop - list.scrollTop
}

function rowsOf(zone: Zone): HTMLElement[] {
  return Array.from(zone.list.children).filter((el): el is HTMLElement => el instanceof HTMLElement && el.tagName === 'LI')
}

/** Where a drop at the pointer would land in `zone`, counted without the row being moved. */
function indexAt(zone: Zone, y: number, from: number): number {
  let to = 0
  rowsOf(zone).forEach((row, i) => {
    if (i !== from && rowTop(zone, row) + row.offsetHeight / 2 < y) to++
  })
  return to
}

function inside(el: HTMLElement, x: number, y: number): boolean {
  const r = el.getBoundingClientRect()
  return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
}

function zoneAt(d: Drag): Zone | null {
  if (d.home) return inside(d.home.scroller, d.x, d.y) ? d.home : null
  for (const zone of zones.values()) if (inside(zone.scroller, d.x, d.y)) return zone
  return null
}

function update(d: Drag): void {
  d.ghost.style.transform = `translate3d(${d.x - d.grip.x}px, ${d.y - d.grip.y}px, 0)`
  const zone = zoneAt(d)
  const to = zone ? indexAt(zone, d.y, d.home === zone ? d.from : -1) : null
  if (zone === d.zone && to === d.to) return
  if (d.zone && d.zone !== zone) d.zone.show(null)
  d.zone = zone
  d.to = to
  d.ghost.classList.toggle('is-over', zone !== null)
  // Over a list it takes on the width of its rows, so that it is plain how it will sit there.
  if (d.kind === 'insert') d.ghost.style.width = `${zone ? zone.list.clientWidth : d.width}px`
  zone?.show({ kind: d.kind, from: zone === d.home ? d.from : -1, to: to!, rowHeight: d.rowHeight })
}

/** Scrolls the list the pointer is near the edge of, a little every frame. */
function scrollNearEdges(): void {
  const d = drag
  if (!d) return
  const zone = d.zone
  if (zone) {
    const r = zone.scroller.getBoundingClientRect()
    const step = d.y < r.top + EDGE_PX ? -(r.top + EDGE_PX - d.y) : d.y > r.bottom - EDGE_PX ? d.y - (r.bottom - EDGE_PX) : 0
    if (step !== 0) {
      const before = zone.scroller.scrollTop
      zone.scroller.scrollTop += Math.sign(step) * Math.min(MAX_SCROLL_PX, Math.ceil((Math.abs(step) / EDGE_PX) * MAX_SCROLL_PX))
      if (zone.scroller.scrollTop !== before) {
        // What is under the pointer has changed although the pointer has not moved.
        d.to = null
        update(d)
      }
    }
  }
  d.frame = requestAnimationFrame(scrollNearEdges)
}

function makeGhost(track: Track, width: number): HTMLElement {
  const ghost = document.createElement('div')
  ghost.className = 'drag-ghost queue-row'
  ghost.style.width = `${width}px`
  ghost.setAttribute('aria-hidden', 'true')
  const thumb = document.createElement('span')
  thumb.className = 'thumb'
  const picture = track.thumb ?? track.cover
  if (picture) {
    const img = document.createElement('img')
    img.className = 'art'
    img.src = picture
    img.alt = ''
    img.dataset.loaded = ''
    thumb.append(img)
  }
  const text = document.createElement('span')
  text.className = 'row-text'
  const title = document.createElement('span')
  title.className = 'row-title'
  title.textContent = track.name
  const sub = document.createElement('span')
  sub.className = 'row-sub'
  sub.textContent = track.artists
  text.append(title, sub)
  ghost.append(thumb, text)
  document.body.append(ghost)
  return ghost
}

/** The click that ends a drag must not also jump to the entry or play the track it started on. */
function swallowNextClick(): void {
  const swallow = (e: MouseEvent): void => {
    e.stopPropagation()
    e.preventDefault()
  }
  window.addEventListener('click', swallow, { capture: true, once: true })
  setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0)
}

function finish(d: Drag): void {
  cancelAnimationFrame(d.frame)
  window.removeEventListener('keydown', onKey, true)
  document.documentElement.classList.remove('is-dragging')
  drag = null
  setDragging(null)
}

function cancel(): void {
  const d = drag
  if (!d) return
  finish(d)
  d.zone?.show(null)
  d.ghost.classList.add('is-leaving')
  setTimeout(() => d.ghost.remove(), LAND_MS)
}

function onKey(e: KeyboardEvent): void {
  if (e.key !== 'Escape') return
  e.stopPropagation()
  cancel()
}

function drop(): void {
  const d = drag
  if (!d) return
  const { zone, to } = d
  if (!zone || to === null || (d.kind === 'move' && to === d.from)) return cancel()
  finish(d)
  // The copy settles into the gap first; only then does the list take on its new order.
  const rows = rowsOf(zone)
  const first = rows[0]
  const top = first ? rowTop(zone, first) + to * d.rowHeight : zone.list.getBoundingClientRect().top
  const left = (first ?? zone.list).getBoundingClientRect().left
  d.ghost.classList.add('is-landing')
  d.ghost.style.transform = `translate3d(${left}px, ${top}px, 0)`
  setTimeout(() => {
    zone.show(null)
    if (d.kind === 'move') moveInQueue(d.track, to)
    else insertIntoQueue(d.track, to)
    d.ghost.remove()
  }, LAND_MS)
}

/**
 * Starts watching a press that may become a drag.
 * @param row the element pressed: a row of a queue list for a move, any row for a track to put in
 */
function press(e: ReactPointerEvent<HTMLElement>, kind: Drag['kind'], track: Track, row: HTMLElement): void {
  if (e.button !== 0 || drag) return
  const startX = e.clientX
  const startY = e.clientY
  const pointerId = e.pointerId
  let started = false

  const move = (ev: PointerEvent): void => {
    if (ev.pointerId !== pointerId) return
    if (!started) {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < THRESHOLD_PX) return
      if (!begin()) return stop()
      started = true
    }
    ev.preventDefault()
    if (!drag) return stop()
    drag.x = ev.clientX
    drag.y = ev.clientY
    update(drag)
  }
  const up = (ev: PointerEvent): void => {
    if (ev.pointerId !== pointerId) return
    stop()
    if (!started || !drag) return
    swallowNextClick()
    drop()
  }
  const lost = (ev: PointerEvent): void => {
    if (ev.pointerId !== pointerId) return
    stop()
    if (started) cancel()
  }
  const stop = (): void => {
    window.removeEventListener('pointermove', move, true)
    window.removeEventListener('pointerup', up, true)
    window.removeEventListener('pointercancel', lost, true)
  }

  const begin = (): boolean => {
    const list = row.parentElement
    const home = kind === 'move' && list ? (zones.get(list) ?? null) : null
    if (kind === 'move' && !home) return false
    // A track can only be put in where a queue is shown.
    if (kind === 'insert' && zones.size === 0) return false
    const rect = row.getBoundingClientRect()
    const rowHeight = kind === 'move' ? row.offsetHeight : (rowsOf([...zones.values()][0])[0]?.offsetHeight ?? FALLBACK_ROW_PX)
    const width = kind === 'move' ? rect.width : Math.min(320, rect.width)
    const grip = kind === 'move' ? { x: startX - rect.left, y: startY - rect.top } : { x: 28, y: rowHeight / 2 }
    getSelection()?.removeAllRanges()
    document.documentElement.classList.add('is-dragging')
    window.addEventListener('keydown', onKey, true)
    drag = {
      kind,
      track,
      from: home ? rowsOf(home).indexOf(row) : -1,
      home,
      ghost: makeGhost(track, width),
      grip,
      rowHeight,
      width,
      x: startX,
      y: startY,
      zone: null,
      to: null,
      frame: 0
    }
    drag.frame = requestAnimationFrame(scrollNearEdges)
    setDragging(kind)
    update(drag)
    return true
  }

  window.addEventListener('pointermove', move, true)
  window.addEventListener('pointerup', up, true)
  window.addEventListener('pointercancel', lost, true)
}

/** For a row of a queue list: pressing and moving it moves the entry. */
export const pressQueueRow = (e: ReactPointerEvent<HTMLElement>, track: Track): void => press(e, 'move', track, e.currentTarget)

/** For a row of any track list: pressing and moving it carries the track into a queue that is shown. */
export const pressTrackRow = (e: ReactPointerEvent<HTMLElement>, track: Track): void => {
  // The menu button is for its menu.
  if ((e.target as HTMLElement).closest('.track-more')) return
  press(e, 'insert', track, e.currentTarget)
}
