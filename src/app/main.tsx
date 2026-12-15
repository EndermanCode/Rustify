import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { loadKept } from '../platform/kept'
import './theme/tokens.css'
import './styles.css'
import './stage/stage.css'
import './stage/spotlight.css'

if (new URLSearchParams(location.search).has('fake-engine')) {
  // This window is not the app but the stand-in for Spotify's page; see `fakeEngine.ts`.
  const { runFakeEngine } = await import('../platform/fakeEngine')
  await runFakeEngine()
} else {
  // The settings and what else the app kept are fetched first. The app itself is loaded after that, so
  // that every part of it finds them there when it starts, the way it would find something built in.
  await loadKept()
  const { default: App } = await import('./App')

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>
  )
}
