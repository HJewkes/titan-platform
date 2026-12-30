# session-layout

**Tier 2, private.** Uses types from [`agent-surface`](/reference/agent-surface) and
[`session-read`](/reference/session-read). It is not on npm; add it inside this repo as
`"@titan-design/session-layout": "workspace:^"`.

## The problem it solves

A set of Claude sessions spread over iTerm2 windows, tabs and splits is gone after a reboot. Each
transcript survives, but not which sessions were open, where, or under which account. This package
defines a file that records that, builds one from what is open, and decides what a restore may
safely open again.

## When to reach for it

You write, read or restore a layout save. To ask iTerm2 what is open, or to jump to a pane, use
[`agent-surface`](/reference/agent-surface). To list running sessions, use
`@titan-design/session-read/live`.

## Example

Verified against the first version. The caller matches panes to processes and checks the disk.

```ts
import { buildSave, planRestore, sessionLayoutSchema } from "@titan-design/session-layout";

const save = buildSave({
  name: "example",
  savedAt: new Date(),
  host: "example-mac",
  versions: { claude: "0.0.0", iterm2: null },
  layout,                                              // from readItermLayout()
  occupants: new Map([[uuid, { kind: "claude", session }]]), // session from readLiveClaudeSessions()
  marks: new Map(),
  defaultConfigDir: "/example/claude-config",
});

const plan = planRestore(sessionLayoutSchema.parse(JSON.parse(text)), {
  live,                                                // from readLiveClaudeSessions()
  panes: new Map([["p1", { cwdExists: true, transcriptExists: true }]]),
});

plan.windows;  // the split trees, holding only panes that will open
plan.launches; // Map { "p1" => { kind: "resume", cwd, session, … } }
plan.skipped;  // [{ pane: "p2", reason: "live", detail: "…" }]
```

## Skip reasons

| Reason | Meaning |
|---|---|
| `live` | The session is already running |
| `agent-chat` | The session belongs to an agent-chat agent, whichever pane shows it; `command` holds the `agent-chat agent resume` line |
| `repeated-session` | An earlier pane in the save already resumes this session |
| `missing-account` | The session's config dir is gone |
| `missing-transcript` | No transcript under the account it was saved with |
| `missing-cwd` | The working directory is gone, or was never known for a session |

A pane with several problems reports the first in that order, with `live` always ahead.

## What it deliberately does not do

- It runs no AppleScript, reads no files and starts no process.
- It does not match a pane to a session. The caller joins them, usually by tty.
- It does not store marks. It copies the ones it is given into the save.

## Gotchas

- `vertical` is iTerm2's word for panes side by side.
- iTerm2 does not report how splits nest. `buildSave` rebuilds them from pane sizes and the
  window's shape, and marks every tab `approximate`.
- A fact you leave out of `panes` counts as missing, so an unchecked session is skipped.
- Read live sessions strictly (`onUnreadable: "throw"`) before planning. One left out of `live`
  would be resumed a second time.
- `defaultConfigDir` is compared as text with each session's `configDir`.
- `buildSave` throws a `ZodError` when its input cannot make a valid save.
- A shell pane has no identity, so restoring twice plans its shell twice.

## Where it came from

New, for the iTerm2 session layer. No earlier code is replaced.
