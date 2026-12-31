import { describe, expect, it } from 'vitest'
import { focusItermSession, readFocusedItermSession, readItermLayout } from './iterm-layout.js'

const ESCAPE_STEP = /swapText\(field, \(character id (\d+)\), "([^"]+)"\)/g

/** Does to a name what the script says it does, so a script that stops escaping fails here. */
const escapedBy = (script: string, property: string, raw: string): string => {
  if (!script.includes(`my escaped(${property} of s)`)) return raw
  return [...script.matchAll(ESCAPE_STEP)].reduce(
    (text, [, code, replacement]) => text.replaceAll(String.fromCharCode(Number(code)), replacement ?? ''),
    raw,
  )
}

const running =
  (answer: (script: string) => string) =>
  async (script: string): Promise<string> =>
    script.includes('is running') ? 'true' : answer(script)

const mac = (answer: (script: string) => string) => ({ platform: 'darwin' as const, runAppleScript: running(answer) })

const session = (uuid: string, name = 'zsh', profile = 'Default') => (script: string): string =>
  `s|${uuid}|/dev/ttys001|120|40|${escapedBy(script, 'profile name', profile)}|${escapedBy(script, 'name', name)}`

const END = '@@end@@'

describe('readItermLayout', () => {
  it('returns windows, tabs and sessions in the order iTerm2 lists them', async () => {
    const layout = await readItermLayout(
      mac(script =>
        ['w|10|20|1210|820', 't|0', session('AAAA')(script), session('BBBB')(script), 't|1', session('CCCC')(script), 'w|-900|0|0|600', 't|1', session('DDDD')(script), END].join('\n'),
      ),
    )

    expect(layout?.windows.map(w => w.tabs.map(t => t.sessions.map(s => s.uuid)))).toEqual([[['AAAA', 'BBBB'], ['CCCC']], [['DDDD']]])
    expect(layout?.windows.map(w => w.tabs.map(t => t.selected))).toEqual([[false, true], [true]])
    expect(layout?.windows.map(w => w.bounds)).toEqual([
      { x: 10, y: 20, width: 1200, height: 800 },
      { x: -900, y: 0, width: 900, height: 600 },
    ])
    expect(layout?.windows[0]?.tabs[0]?.sessions[0]).toEqual({
      uuid: 'AAAA',
      tty: '/dev/ttys001',
      columns: 120,
      rows: 40,
      profileName: 'Default',
      name: 'zsh',
    })
  })

  it('a session name holding the field separator does not shift the next field', async () => {
    const name = 'build | test\ns|FAKE %7C 100%\r'
    const profile = 'Work|Dark'
    const layout = await readItermLayout(
      mac(script => ['w|0|0|100|100', 't|1', session('AAAA', name, profile)(script), session('BBBB')(script), END].join('\n')),
    )

    const sessions = layout?.windows[0]?.tabs[0]?.sessions
    expect(sessions?.map(s => [s.uuid, s.profileName, s.name])).toEqual([
      ['AAAA', profile, name],
      ['BBBB', 'Default', 'zsh'],
    ])
  })

  it('returns an empty layout when iTerm2 is up with no windows', async () => {
    expect(await readItermLayout(mac(() => END))).toEqual({ windows: [] })
  })

  it.each([
    ['is cut short', 'w|0|0|100|100\nt|1'],
    ['is empty', ''],
    ['has a session outside any tab', `s|AAAA|/dev/ttys001|120|40|Default|zsh\n${END}`],
    ['has a size that is not a number', `w|0|0|100|100\nt|1\ns|AAAA|/dev/ttys001|wide|40|Default|zsh\n${END}`],
    ['has a tab with no selected flag', `w|0|0|100|100\nt\n${END}`],
    ['has a record with a field too many', `w|0|0|100|100|5\n${END}`],
  ])('returns undefined when the answer %s', async (_label, answer) => {
    expect(await readItermLayout(mac(() => answer))).toBeUndefined()
  })
})

describe('focusItermSession', () => {
  it('selects the session it was given', async () => {
    const scripts: string[] = []
    const outcome = await focusItermSession(
      'AAAA',
      mac(script => {
        scripts.push(script)
        return '@@focused@@'
      }),
    )

    expect(outcome).toBe('focused')
    expect(scripts).toHaveLength(1)
    expect(scripts[0]).toContain('if (unique ID of s) is "AAAA" then')
    expect(scripts[0]).toMatch(/select t\s+select s\s+select w\s+activate/)
  })

  it('reports gone when iTerm2 lists no such session', async () => {
    expect(await focusItermSession('AAAA', mac(() => '@@gone@@'))).toBe('gone')
  })

  it('reports undefined, never gone, for an answer that is neither sentinel', async () => {
    expect(await focusItermSession('AAAA', mac(() => ''))).toBeUndefined()
  })
})

describe('when iTerm2 cannot be asked', () => {
  const failing = mac(() => {
    throw new Error('osascript failed')
  })
  const notRunning = { platform: 'darwin' as const, runAppleScript: async (): Promise<string> => 'false' }
  const notMac = { ...mac(() => END), platform: 'linux' as const }

  it.each([
    ['osascript fails', failing],
    ['iTerm2 is not running', notRunning],
    ['this is not a Mac', notMac],
  ])('both answer undefined when %s', async (_label, options) => {
    expect(await readItermLayout(options)).toBeUndefined()
    expect(await focusItermSession('AAAA', options)).toBeUndefined()
  })
})

describe('readFocusedItermSession', () => {
  /** An iTerm2 whose current session is AAAA; it answers only for the guards the script really has. */
  const showing = ({ inFront = true, windows = 1 }) =>
    mac(script => {
      if (!inFront && script.includes('if not frontmost then return "@@unfocused@@"')) return '@@unfocused@@'
      if (windows === 0 && script.includes('if current window is missing value then return "@@unfocused@@"')) return '@@unfocused@@'
      return windows === 0 ? 'missing value' : 'AAAA'
    })

  it('returns the current session while iTerm2 is in front', async () => {
    expect(await readFocusedItermSession(showing({}))).toBe('AAAA')
  })

  it('no pane counts as focused while another app is in front', async () => {
    expect(await readFocusedItermSession(showing({ inFront: false }))).toBeNull()
  })

  it('returns null when iTerm2 is in front with no window', async () => {
    expect(await readFocusedItermSession(showing({ windows: 0 }))).toBeNull()
  })

  it.each(['', 'missing value', '@@gone@@'])('returns undefined when the answer is "%s"', async answer => {
    expect(await readFocusedItermSession(mac(() => answer))).toBeUndefined()
  })

  it('returns undefined when osascript fails', async () => {
    const failing = mac(() => {
      throw new Error('not allowed')
    })

    expect(await readFocusedItermSession(failing)).toBeUndefined()
  })

  it('asks nothing of an iTerm2 that is not running, so it is never started', async () => {
    const scripts: string[] = []
    const runAppleScript = async (script: string): Promise<string> => {
      scripts.push(script)
      return 'false'
    }

    expect(await readFocusedItermSession({ platform: 'darwin', runAppleScript })).toBeUndefined()
    expect(scripts).toHaveLength(1)
    expect(scripts[0]).toContain('is running')
  })

  it('returns undefined off a Mac', async () => {
    expect(await readFocusedItermSession({ platform: 'linux', runAppleScript: async () => 'AAAA' })).toBeUndefined()
  })
})
