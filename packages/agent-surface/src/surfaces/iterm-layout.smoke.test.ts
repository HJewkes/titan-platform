import { describe, expect, it } from 'vitest'
import { focusItermSession, readFocusedItermSession, readItermLayout } from './iterm-layout.js'

/** Opt-in even on a Mac, because focusing a pane takes the keyboard from whoever is typing. */
const live = process.platform === 'darwin' && process.env.AGENT_SURFACE_LIVE_ITERM === '1'

describe.runIf(live)('a running iTerm2', () => {
  it('lists its sessions, focuses one of them and reports an unknown one gone', async () => {
    const layout = await readItermLayout()
    const sessions = layout?.windows.flatMap(w => w.tabs.flatMap(t => t.sessions)) ?? []
    const [first] = sessions

    expect(layout?.windows.map(w => w.tabs.filter(t => t.selected).length)).toEqual(layout?.windows.map(() => 1))
    expect(first?.tty).toMatch(/^\/dev\/ttys\d+$/)
    expect(first?.columns).toBeGreaterThan(0)
    expect(first?.profileName).not.toBe('')
    expect(await focusItermSession(first?.uuid ?? '')).toBe('focused')
    expect(await readFocusedItermSession()).toBe(first?.uuid)
    expect(await focusItermSession('00000000-0000-4000-8000-000000000000')).toBe('gone')
  })
})
