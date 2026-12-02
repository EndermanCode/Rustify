// The app's own title bar: the empty part moves the window, the right end holds the window controls.

import type { ReactNode } from 'react'
import { engine } from '../../platform/engine'
import { WinCloseIcon, WinMaximizeIcon, WinMinimizeIcon } from './icons'

/** @param center sits in the middle of the window, whatever is to its left and right */
export function TitleBar({ left, center, right }: { left?: ReactNode; center?: ReactNode; right?: ReactNode }) {
  const { shell } = engine
  return (
    <header className="titlebar" data-tauri-drag-region>
      <div className="titlebar-group" data-tauri-drag-region>
        {left}
      </div>
      {center && <div className="titlebar-center">{center}</div>}
      <div className="titlebar-group" data-tauri-drag-region>
        {right}
        {shell.native && (
          <div className="window-controls">
            <button type="button" aria-label="Minimieren" onClick={shell.minimize}>
              <WinMinimizeIcon size={10} />
            </button>
            <button type="button" aria-label="Maximieren" onClick={shell.toggleMaximize}>
              <WinMaximizeIcon size={10} />
            </button>
            <button type="button" className="is-close" aria-label="Schließen" onClick={shell.close}>
              <WinCloseIcon size={10} />
            </button>
          </div>
        )}
      </div>
    </header>
  )
}
