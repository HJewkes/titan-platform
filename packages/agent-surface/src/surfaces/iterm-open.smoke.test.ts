import { describe, expect, it } from 'vitest'
import type { LaunchPlan } from '../types.js'
import type { Launcher } from './command.js'
import { readItermLayout } from './iterm-layout.js'
import { openItermLayout } from './iterm-open.js'
import { itermSurface } from './iterm.js'

/** Opt-in even on a Mac, because it opens a window on somebody's desktop. */
const live = process.platform === 'darwin' && process.env.AGENT_SURFACE_LIVE_ITERM === '1'

const launcher: Launcher = { argv: id => ['/bin/echo', id], relaunchPath: id => `/tmp/${id}` }

const plan = (agentId: string): LaunchPlan => ({
  agentId,
  bin: '/usr/bin/true',
  args: [],
  cwd: '/',
  env: {},
  title: agentId,
  surface: 'iterm-window',
})

describe.runIf(live)('a running iTerm2', () => {
  it('opens a tab of two panes and a second tab in one new window', async () => {
    const plans = new Map(['a', 'b', 'c'].map(id => [id, plan(id)]))
    const tabs = [{ root: { split: 'vertical' as const, children: [{ pane: 'a' }, { pane: 'b' }] }, selected: true }, { root: { pane: 'c' } }]

    const result = await openItermLayout({ windows: [{ bounds: { x: 80, y: 80, width: 900, height: 500 }, tabs }] }, plans, launcher)
    const opened = result.opened.map(({ to }) => to)
    try {
      const layout = await readItermLayout()
      const ours = layout?.windows.filter(w => w.tabs.some(t => t.sessions.some(s => opened.includes(s.uuid))))

      expect(result).toMatchObject({ failed: [], unknown: [] })
      expect(ours?.map(w => w.tabs.map(t => t.sessions.length))).toEqual([[2, 1]])
    } finally {
      const surface = itermSurface('iterm-window', launcher)
      for (const paneRef of opened) await surface.close({ surface: 'iterm-window', paneRef, ownsSurface: true })
    }
  }, 60_000)
})
