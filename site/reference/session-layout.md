# session-layout

**Tier 2, private.** Uses types from [`agent-surface`](/reference/agent-surface) and
[`session-read`](/reference/session-read), and [`store-sqlite`](/reference/store-sqlite) for the
marks. It is not on npm; add it inside this repo as
`"@titan-design/session-layout": "workspace:^"`.

## The problem it solves

A set of Claude sessions spread over iTerm2 windows, tabs and splits is gone after a reboot. Each
transcript survives, but not which sessions were open, where, or under which account. This package
defines a file that records that, builds one from what is open, and decides what a restore may
safely open again. It also keeps the marks a user puts on a session: group, order, star, colour,
note and tags.

## When to reach for it

You write, read or restore a layout save, mark sessions, or list the ones that closed. To ask iTerm2 what is open, or to jump to a pane, use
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

## Marks and closed sessions

```ts
import { openMarksStore, sessionPredecessors } from "@titan-design/session-layout";

const store = openMarksStore(file);
const readAt = new Date(); // before the read, so a late write cannot undo a newer one
const live = await readLiveClaudeSessions(configDirs);

for (const session of store.observe({ configDirs, live, readAt })) {
  store.carry(session, sessionPredecessors(session.sessionId, readTranscript));
}

store.update({ configDir, sessionId }, { starred: true, addTags: ["demo"] });
store.markLookedAt({ configDir, sessionId }, new Date());
store.lookedAt({ configDir, sessionId }); // null when never looked at
store.recentlyClosed(); // newest first
```

`/branch` and `/clear` give a running process a new session id, and a fork starts one. `observe`
returns the live sessions that are not settled yet, and `carry` copies the nearest predecessor's
marks onto each, once. The old session keeps its marks and is listed as closed when nothing runs it.

- Claude Code names the old session in the new transcript's `derived-from` record. Only the
  relations `branch`, `fork` and `clear` count. `subprocess` names the session that launched this
  one, and `compact` and `resume` name the session itself.
- That record can be written after the new id appears, so call `carry` again until it settles.
- Call `observe` and `carry` before `update`. A session that already has marks receives none.
- `markLookedAt` only moves the time forward. Call `observe` first: for a session it has not
  recorded, `markLookedAt` stores nothing and returns `false`. A new session id starts with no
  looked-at time, because `carry` copies marks only.
- A closed session leaves the list after a week, and its looked-at time goes with it. Its marks stay.

## Skip reasons

| Reason | Meaning |
|---|---|
| `live` | The session is already running |
| `agent-chat` | The session belongs to an agent-chat agent, whichever pane shows it; `command` holds the `agent-chat agent resume` line |
| `agents-unknown` | `planRestore` was given `{ agentsUnknown: true }`, so any session might be an agent's |
| `repeated-session` | An earlier pane in the save already resumes this session |
| `missing-account` | The session's config dir is gone |
| `missing-transcript` | No transcript under the account it was saved with |
| `missing-cwd` | The working directory is gone, or was never known for a session |
| `shell` | A plain shell or remote pane, when `planRestore` was given `{ shells: false }` |

A pane with several problems reports the first in that order, with `live` always ahead.

## What it deliberately does not do

- It runs no AppleScript and starts no process. The marks file is the only file it opens.
- It does not match a pane to a session. The caller joins them, usually by tty.
- `buildSave` does not read the marks store. It copies the marks it is given into the save.

## Gotchas

- `vertical` is iTerm2's word for panes side by side.
- iTerm2 does not report how splits nest. `buildSave` rebuilds them from pane sizes and the
  window's shape, and marks every tab `approximate`.
- A fact you leave out of `panes` counts as missing, so an unchecked session is skipped.
- Read live sessions strictly (`onUnreadable: "throw"`) before planning or `observe`. One left out
  of `live` would be resumed a second time, or listed as closed.
- The marks file does not use WAL. Two processes creating it at once would fail on the switch.
- `defaultConfigDir` is compared as text with each session's `configDir`.
- `buildSave` throws a `ZodError` when its input cannot make a valid save.
- A shell pane has no identity, so restoring twice plans its shell twice. Pass `{ shells: false }` as
  the third argument to leave shells out.

## Where it came from

New, for the iTerm2 session layer. No earlier code is replaced.
