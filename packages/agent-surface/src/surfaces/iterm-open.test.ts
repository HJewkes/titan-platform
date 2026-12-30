import { describe, expect, it } from 'vitest'
import type { LaunchPlan } from '../types.js'
import type { Launcher } from './command.js'
import { openItermLayout, type ItermLayoutNode, type SavedItermLayout, type SavedItermTab } from './iterm-open.js'
import { SurfaceRefused } from './options.js'

const launcher: Launcher = {
  argv: id => ['titan-agent-launch', `/state/${id}/plan.json`],
  relaunchPath: id => `/state/${id}/relaunch`,
}

const plan = (agentId: string, cwd = '/work'): LaunchPlan => ({
  agentId,
  bin: 'agent',
  args: [],
  cwd,
  env: {},
  title: 'synthetic',
  surface: 'iterm-window',
})

const plansFor = (...panes: string[]): Map<string, LaunchPlan> => new Map(panes.map(pane => [pane, plan(pane)]))

const BOUNDS = { x: -900, y: 20, width: 800, height: 600 }

const windowOf = (...tabs: SavedItermTab[]) => ({ bounds: BOUNDS, tabs })
const oneTab = (root: ItermLayoutNode): SavedItermLayout => ({ windows: [windowOf({ root })] })
const beside = (...children: ItermLayoutNode[]): ItermLayoutNode => ({ split: 'vertical', children })
const stacked = (...children: ItermLayoutNode[]): ItermLayoutNode => ({ split: 'horizontal', children })
const pane = (id: string): ItermLayoutNode => ({ pane: id })

const kindOf = (script: string): string => {
  if (script.includes('create window')) return 'window'
  if (script.includes('create tab')) return 'tab'
  if (script.includes('split vertically')) return 'vertical'
  return script.includes('split horizontally') ? 'horizontal' : 'show'
}

/** Records each call as `<kind> <pane>@<place>`; `answers` overrides what one pane's call gets back. */
const fakeIterm = (answers: Record<string, string | Error> = {}) => {
  const calls: string[] = []
  const scripts: string[] = []
  const args: string[][] = []
  let windows = 0
  const runAppleScript = async (script: string, argv: readonly string[] = []): Promise<string> => {
    if (script.includes('is running')) return 'true'
    scripts.push(script)
    args.push([...argv])
    const kind = kindOf(script)
    if (kind === 'show') {
      calls.push(`show ${argv[0]}`)
      return ''
    }
    const id = /\/state\/(\w+)\//.exec(argv[0] ?? '')?.[1] ?? ''
    calls.push(`${kind} ${id}@${argv.slice(2).join(',')}`)
    const answer = answers[id]
    if (answer instanceof Error) throw answer
    if (answer !== undefined) return answer
    return `@@opened@@|new-${id}|${kind === 'window' ? `win${++windows}` : ''}`
  }
  return { calls, scripts, args, options: { platform: 'darwin' as const, runAppleScript } }
}

const FIRST_WINDOW = '-900,20,-100,620'

describe('openItermLayout', () => {
  it('opens each window with its tabs and splits, and pairs old uuids with new', async () => {
    const iterm = fakeIterm()
    const layout = { windows: [windowOf({ root: beside(pane('a'), pane('b')) }, { root: pane('c') }), windowOf({ root: pane('d') })] }

    const result = await openItermLayout(layout, plansFor('a', 'b', 'c', 'd'), launcher, iterm.options)

    expect(iterm.calls).toEqual([`window a@${FIRST_WINDOW}`, 'vertical b@new-a', 'tab c@win1', `window d@${FIRST_WINDOW}`])
    expect(result).toEqual({
      opened: ['a', 'b', 'c', 'd'].map(id => ({ from: id, to: `new-${id}` })),
      failed: [],
      unknown: [],
    })
  })

  it('opens every column before splitting one, so a nested split divides only its own column', async () => {
    const iterm = fakeIterm()

    await openItermLayout(oneTab(beside(stacked(pane('a'), pane('b')), pane('c'))), plansFor('a', 'b', 'c'), launcher, iterm.options)

    expect(iterm.calls).toEqual([`window a@${FIRST_WINDOW}`, 'vertical c@new-a', 'horizontal b@new-a'])
  })

  it('a cwd with quotes never reaches the AppleScript', async () => {
    const cwd = `/work/it's a "quoted" dir`
    const profileName = 'Night "Owl"'
    const plain = fakeIterm()
    const quoted = fakeIterm()

    await openItermLayout(oneTab(pane('a')), plansFor('a'), launcher, plain.options)
    await openItermLayout(oneTab({ pane: 'a', profileName }), new Map([['a', plan('a', cwd)]]), launcher, quoted.options)

    expect(quoted.scripts).toEqual(plain.scripts)
    expect(quoted.args.flat().filter(arg => arg.includes('quoted'))).toEqual([])
    expect(quoted.args[0]?.[1]).toBe(profileName)
  })

  it('runs only the launcher command, passed as the first argument', async () => {
    const iterm = fakeIterm()

    await openItermLayout(oneTab(pane('a')), plansFor('a'), launcher, iterm.options)

    expect(iterm.args[0]?.[0]).toBe(`"/bin/zsh" "-lic" "'titan-agent-launch' '/state/a/plan.json'; exec /bin/zsh -l"`)
  })

  it('shows the tab that was selected', async () => {
    const iterm = fakeIterm()
    const layout = { windows: [windowOf({ root: pane('a'), selected: true }, { root: pane('b') })] }

    await openItermLayout(layout, plansFor('a', 'b'), launcher, iterm.options)

    expect(iterm.calls.at(-1)).toBe('show new-a')
  })

  it('puts focus back after each pane, and never closes or types into one', async () => {
    const iterm = fakeIterm()
    const layout = { windows: [windowOf({ root: beside(pane('a'), stacked(pane('b'), pane('c'))) }, { root: pane('d'), selected: true })] }

    await openItermLayout(layout, plansFor('a', 'b', 'c', 'd'), launcher, iterm.options)

    expect(iterm.scripts).toHaveLength(5)
    for (const script of iterm.scripts) {
      expect(script).toMatch(/set priorWindow to current window[\s\S]*select priorWindow/)
      expect(script).not.toMatch(/\bclose\b|write text|\bactivate\b/)
    }
  })
})

describe('when a pane does not open', () => {
  it('reports the first pane of a window and still opens the rest in one window', async () => {
    const iterm = fakeIterm({ a: '@@failed@@|No profile %7C here' })
    const layout = { windows: [windowOf({ root: beside(pane('a'), pane('b'), pane('c')) }, { root: pane('d') })] }

    const result = await openItermLayout(layout, plansFor('a', 'b', 'c', 'd'), launcher, iterm.options)

    expect(result.failed).toEqual([{ pane: 'a', reason: 'No profile | here' }])
    expect(result.opened.map(({ from }) => from)).toEqual(['b', 'c', 'd'])
    expect(iterm.calls).toEqual([`window a@${FIRST_WINDOW}`, `window b@${FIRST_WINDOW}`, 'vertical c@new-b', 'tab d@win1'])
  })

  it.each([
    ['osascript is killed', new Error('timed out'), 'timed out'],
    ['the error came after the create', '@@maybe-opened@@|lost it', 'lost it'],
    ['the answer is empty', '', 'iTerm2 gave no answer'],
  ])('reports a pane as unknown and tries it once when %s', async (_label, answer, reason) => {
    const iterm = fakeIterm({ b: answer })

    const result = await openItermLayout(oneTab(beside(pane('a'), pane('b'), pane('c'))), plansFor('a', 'b', 'c'), launcher, iterm.options)

    expect(result.unknown).toEqual([{ pane: 'b', reason }])
    expect(result.failed).toEqual([])
    expect(iterm.calls).toEqual([`window a@${FIRST_WINDOW}`, 'vertical b@new-a', 'vertical c@new-a'])
  })

  it.each([
    ['what osascript wrote to stderr', { stderr: 'Not authorised (-1743)\n', code: 1, killed: false }, 'Not authorised (-1743)'],
    ['the timeout', { stderr: '', code: null, killed: true }, 'iTerm2 gave no answer within 10s'],
    ['the exit code when there is nothing else', { stderr: '', code: 1, killed: false }, 'osascript failed with exit code 1'],
  ])('gives %s as the reason when osascript fails, never the script', async (_label, details, reason) => {
    const runAppleScript = async (script: string, args: readonly string[] = []): Promise<string> => {
      if (script.includes('is running')) return 'true'
      const cmd = ['osascript', '-e', script, ...args].join(' ')
      throw Object.assign(new Error(`Command failed: ${cmd}\n${details.stderr}`), { ...details, cmd })
    }

    const result = await openItermLayout(oneTab(pane('a')), plansFor('a'), launcher, { platform: 'darwin', runAppleScript })

    expect(result).toEqual({ opened: [], failed: [], unknown: [{ pane: 'a', reason }] })
  })

  it('reports a pane with no plan, or an id iTerm2 cannot carry, without asking iTerm2', async () => {
    const iterm = fakeIterm()
    const plans = new Map([['b', plan('has"quote')], ['c', plan('c')]])

    const result = await openItermLayout(oneTab(beside(pane('a'), pane('b'), pane('c'))), plans, launcher, iterm.options)

    expect(result.failed.map(({ pane: id }) => id)).toEqual(['a', 'b'])
    expect(iterm.calls).toEqual([`window c@${FIRST_WINDOW}`])
  })
})

describe('refusing before anything opens', () => {
  it('throws when iTerm2 cannot be asked', async () => {
    const iterm = fakeIterm()
    const options = { ...iterm.options, platform: 'linux' as const }

    await expect(openItermLayout(oneTab(pane('a')), plansFor('a'), launcher, options)).rejects.toBeInstanceOf(SurfaceRefused)
    expect(iterm.calls).toEqual([])
  })

  it('throws when the layout lists one pane twice, which would start its plan twice', async () => {
    const iterm = fakeIterm()

    await expect(openItermLayout(oneTab(beside(pane('a'), pane('a'))), plansFor('a'), launcher, iterm.options)).rejects.toThrow(/more than once/)
    expect(iterm.calls).toEqual([])
  })
})
