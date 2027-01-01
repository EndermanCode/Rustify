// Context menus and popovers. They grow out of the point or button that opened them.

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { usePresence } from '../presence'
import { CheckIcon, ChevronRightIcon } from './icons'

export interface MenuItem {
  label: string
  detail?: string
  icon?: ReactNode
  checked?: boolean
  disabled?: boolean
  onSelect?(): void
  /** Choosing the item shows these items in place of the menu, under the item's label as title. */
  submenu?: MenuItem[]
  /** Fetches what the submenu should really show; `submenu` stands in until the answer is there. */
  submenuLoad?(): Promise<MenuItem[]>
}

interface Anchor {
  x: number
  y: number
  /** Which way the menu opens from the anchor point. */
  grow: 'down' | 'up'
  align: 'start' | 'end'
}

interface OpenMenu {
  /** Tells this opening from the next, so that nothing of one menu is left in the one after it. */
  id: number
  anchor: Anchor
  title?: string
  items: MenuItem[]
  returnFocus: HTMLElement | null
}

interface MenuApi {
  /** Opens a menu at the pointer, for a right-click. */
  openAt(event: { clientX: number; clientY: number; preventDefault(): void }, items: MenuItem[]): void
  /** Opens a menu attached to a button. */
  openFrom(button: HTMLElement, items: MenuItem[], options?: { title?: string; grow?: 'down' | 'up' }): void
}

const Context = createContext<MenuApi | null>(null)

export function useMenu(): MenuApi {
  const value = useContext(Context)
  if (!value) throw new Error('useMenu outside MenuProvider')
  return value
}

const MARGIN = 8

/** How long a menu takes to leave; matches the transition in the stylesheet. */
const EXIT_MS = 160

function MenuSurface({ menu, closing, onClose }: { menu: OpenMenu; closing: boolean; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [style, setStyle] = useState<CSSProperties>({ visibility: 'hidden' })
  const [sub, setSub] = useState<{ title: string; items: MenuItem[]; loading: boolean } | null>(null)
  const title = sub?.title ?? menu.title
  const items = sub?.items ?? menu.items

  // Place the menu once its size is known, keeping it inside the window.
  useLayoutEffect(() => {
    const el = ref.current!
    // Layout size, not the bounding box: the menu is still scaled down at this point.
    const width = el.offsetWidth
    const height = el.offsetHeight
    const { x, y, grow, align } = menu.anchor
    const up = grow === 'up' ? y - height >= MARGIN : y + height > innerHeight - MARGIN && y - height >= MARGIN
    const end = align === 'end' ? x - width >= MARGIN : x + width > innerWidth - MARGIN
    const left = Math.min(Math.max(end ? x - width : x, MARGIN), innerWidth - width - MARGIN)
    const top = Math.min(Math.max(up ? y - height : y, MARGIN), innerHeight - height - MARGIN)
    setStyle({ left, top, transformOrigin: `${end ? 'right' : 'left'} ${up ? 'bottom' : 'top'}` })
  }, [menu, sub])

  // Focus moves in once the menu is placed; while it is still hidden it could not take it.
  useLayoutEffect(() => {
    const el = ref.current!
    if (style.visibility === 'hidden' || closing || el.contains(document.activeElement)) return
    el.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)')?.focus({ preventScroll: true })
  }, [style, closing])

  useEffect(() => {
    if (closing) return
    const close = (): void => onClose()
    const onPointer = (e: PointerEvent): void => {
      if (!ref.current?.contains(e.target as Node)) onClose()
    }
    window.addEventListener('pointerdown', onPointer, true)
    window.addEventListener('resize', close)
    window.addEventListener('blur', close)
    // A long menu scrolls; turning the wheel anywhere else dismisses it.
    const onWheel = (e: WheelEvent): void => {
      if (!ref.current?.contains(e.target as Node)) onClose()
    }
    window.addEventListener('wheel', onWheel, { passive: true })
    return () => {
      window.removeEventListener('pointerdown', onPointer, true)
      window.removeEventListener('resize', close)
      window.removeEventListener('blur', close)
      window.removeEventListener('wheel', onWheel)
    }
  }, [onClose, closing])

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault()
      e.stopPropagation()
      onClose()
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const items = [...ref.current!.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)')]
    const index = items.indexOf(document.activeElement as HTMLElement)
    items[(index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
  }

  return (
    <div ref={ref} key={sub ? 'sub' : 'top'} className="menu" role="menu" aria-label={title} style={style} data-state={closing ? 'closing' : 'open'} inert={closing} onKeyDown={onKeyDown} onContextMenu={(e) => e.preventDefault()}>
      {title && (
        <p className="menu-title">
          {title}
          {sub?.loading && <span className="spinner" />}
        </p>
      )}
      {items.length === 0 && <p className="menu-title">Nichts vorhanden</p>}
      {items.map((item, i) => (
        <button
          // Two playlists may share a name.
          key={`${i}:${item.label}`}
          type="button"
          role={item.checked === undefined ? 'menuitem' : 'menuitemradio'}
          aria-checked={item.checked}
          disabled={item.disabled}
          onClick={() => {
            if (item.submenu) {
              const title = item.label
              setSub({ title, items: item.submenu, loading: !!item.submenuLoad })
              const settle = (loaded?: MenuItem[]): void => setSub((now) => (now?.title === title ? { title, items: loaded ?? now.items, loading: false } : now))
              item.submenuLoad?.().then(settle, () => settle())
              return
            }
            onClose()
            item.onSelect?.()
          }}
        >
          {item.icon && <span className="menu-icon">{item.icon}</span>}
          <span className="menu-label">
            {item.label}
            {item.detail && <small>{item.detail}</small>}
          </span>
          {item.checked && <CheckIcon size={16} />}
          {item.submenu && <ChevronRightIcon size={16} />}
        </button>
      ))}
    </div>
  )
}

export function MenuProvider({ children }: { children: ReactNode }) {
  const [menu, setMenu] = useState<OpenMenu | null>(null)
  const opened = useRef(0)
  const menuRef = useRef(menu)
  menuRef.current = menu
  const presence = usePresence(menu, EXIT_MS)

  const close = useCallback(() => {
    menuRef.current?.returnFocus?.focus({ preventScroll: true })
    setMenu(null)
  }, [])

  const api = useMemo<MenuApi>(
    () => ({
      openAt(event, items) {
        event.preventDefault()
        setMenu({ id: ++opened.current, anchor: { x: event.clientX, y: event.clientY, grow: 'down', align: 'start' }, items, returnFocus: null })
      },
      openFrom(button, items, options = {}) {
        const rect = button.getBoundingClientRect()
        const grow = options.grow ?? 'down'
        setMenu({
          id: ++opened.current,
          anchor: { x: rect.right, y: grow === 'up' ? rect.top - 8 : rect.bottom + 6, grow, align: 'end' },
          title: options.title,
          items,
          returnFocus: button
        })
      }
    }),
    []
  )

  return (
    <Context.Provider value={api}>
      {children}
      {presence.value && <MenuSurface key={presence.value.id} menu={presence.value} closing={presence.closing} onClose={close} />}
    </Context.Provider>
  )
}
