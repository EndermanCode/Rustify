// Stands in for Spotify's page in the engine window, for working on the app without Spotify: the
// made-up engine of the browser preview, speaking over the events the real engine script uses. With
// it the real shell runs end to end on any system. Started by the shell in development builds when
// RUSTIFY_ENGINE_FAKE is set; see DEVELOPMENT.md.

import { emit, listen } from '@tauri-apps/api/event'
import { EVENTS, type EngineStatus, type PlayerState, type RpcReply, type RpcRequest } from '../core/protocol'
import { createMockEngine } from './mockEngine'

export async function runFakeEngine(): Promise<void> {
  const engine = createMockEngine()
  const boot = crypto.randomUUID()
  let status: EngineStatus | null = null
  let state: PlayerState | null = null
  const announce = (): void => {
    if (status) void emit(EVENTS.status, status)
    if (state) void emit(EVENTS.state, state)
  }

  await listen<RpcRequest>(EVENTS.call, ({ payload }) => {
    const reply: RpcReply = { id: payload.id, ok: true }
    const method = engine.api[payload.method] as (...args: unknown[]) => Promise<unknown>
    Promise.resolve()
      .then(() => method(...payload.args))
      .then(
        (result) => (reply.result = result),
        (err: unknown) => {
          reply.ok = false
          reply.error = err instanceof Error ? err.message : String(err)
        }
      )
      .then(() => emit(EVENTS.reply, reply))
  })
  await listen(EVENTS.hello, announce)

  engine.onStatus((next) => {
    status = { ...next, boot }
    void emit(EVENTS.status, status)
  })
  engine.onState((next) => {
    state = next
    void emit(EVENTS.state, state)
  })
  document.body.textContent = 'Stand-in for Spotify, for development.'
}
