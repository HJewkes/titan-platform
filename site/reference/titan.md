# titan

**Product.** Private, never published. Depends on [`health`](/reference/health),
[`daemon`](/reference/daemon), [`session-layout`](/reference/session-layout) and
[`agent-surface`](/reference/agent-surface).

```sh
pnpm build
node products/titan/dist/bin.js health sample
```

## The problem it solves

The factory's uptime had no record. A probe that ran from a coordinating session cost a
model turn each time, and a shell stopgap kept rows nobody could fold into an uptime figure.
`titan` is the host CLI that samples this host's services from code and keeps every result
in the append-only store from `health`.

The primitive it adds is a **sampling tick**: probe every target in parallel, measure the
sampler's own cost, then write all of it in one transaction. One wakeup and one commit per
minute, whatever the number of targets.

## When to reach for it

Run `titan health sample` once a minute on the host that runs the services (a systemd user
timer on a Linux host). Reach for the [`health`](/reference/health) package instead when
you are building a probe, a store or an uptime report into another product.

## `titan health sample`

```sh
titan health sample [--db <path>]
```

- The store defaults to `$XDG_STATE_HOME/titan/health.sqlite3` (`~/.local/state/titan/`).
- It exits 0 when the tick is stored, whatever the targets answered: a down target is a
  `fail` row, not an error. It exits 2, naming the path, when the store cannot be opened or
  written, because that minute is then missing from the record.
- It makes no model or tool calls and needs no credential. It reads `GET /health` on
  loopback, the target's pid file and the store.

### Targets

The default target is `factory`:

| Field | Value |
|---|---|
| `url` | `http://127.0.0.1:7410/health` |
| `timeoutMs` | 5000 |
| `expectPort` | 7410 |
| identity | the pid in `$XDG_STATE_HOME/titan-factory/daemon.pid` |
| `observe` | `startedAt`, `uptimeSeconds`, `restartCount`, `uncleanStartsTotal`, `restartsToday`, `build.sha`, `version` |

The observed fields are serve's own restart counters. A minutely probe cannot see a restart
that comes back within a few seconds, so the sampler stores what serve reports and never
infers restarts from gaps between samples.

`$XDG_CONFIG_HOME/titan/host.json` can override a target by name or add one:

```json
{ "health": { "targets": [{ "name": "factory", "url": "http://127.0.0.1:7411/health" }] } }
```

An entry may set `url`, `timeoutMs`, `expectPort`, `observe` and `pidStateDir`. A new
name needs a `url`. A missing file leaves the defaults quietly; a file that does not parse
or validate leaves the defaults and prints one line to stderr.

### The self row

Each tick ends with one row for target `titan-health-sampler`, kind `self`, status `pass`.
Its `observed` holds `cpuUserUs`, `cpuSystemUs`, `fsReadBlocks`, `fsWriteBlocks`,
`voluntaryCtx`, `involuntaryCtx`, `maxRssKb`, `wallMs` and `targets`.

## `titan health uptime`

```sh
titan health uptime <target> [--window 24h] [--end <iso>] [--min 0.99] [--json] [--db <path>]
```

- `--window` is `<n>m`, `<n>h` or `<n>d` ending at `--end` (default now). The store is
  opened read-only; a store that cannot be opened exits 2 with its path.
- The report comes from `uptime` in [`health`](/reference/health): slots, up, down,
  unknown and missing, `upShareOfWindow`, `upShareOfObserved` and the gaps. A missing
  minute is never up.
- `restarts` and `uncleanStarts` are the deltas of serve's own `restartCount` and
  `uncleanStartsTotal` between the first and last sample in the window that carries them,
  as `{ first, last, delta, counterReset }`. When a counter drops anywhere in the window
  (serve's state file was reset), `counterReset` is true and `delta` is null rather than
  negative or undercounted.
- Text prints at most 10 gaps, longest first. `--json` prints all of them, oldest first.
- `--min` exits 1 when `upShareOfWindow` is below it; a window with no whole slot counts as 0.

## `titan health cost`

```sh
titan health cost [--window 24h] [--end <iso>] [--json] [--db <path>]
```

It folds the `self` rows in the window: `ticks` (wakeups), then the mean and max per tick
of `wallMs`, `cpuMs` (user plus system), `fsReadBlocks`, `fsWriteBlocks` and
`contextSwitches` (voluntary plus involuntary), the max `maxRssKb`, and `store` from
`storeStats` (rows, bytes, oldest and newest `ts`).

## `titan health import`

```sh
titan health import <jsonl> [--target factory] [--db <path>]
```

It loads the shepherd-health stopgap log. Each line `{ts, up, code, secs, sha, running,
pendingGates}` becomes a sample of `--target` with kind `http`, status `pass` when `up`
else `fail`, `latencyMs` from `secs`, `observed` holding `code`, `build.sha`, `running`
and `pendingGates` when present, and source `import:shepherd-health`. The dedup key is the
sha256 of the file's base name and the raw line, so importing the same file twice gives the
same row count. Lines that do not parse are skipped and counted; it prints the imported,
duplicate and bad counts.

## `titan host doctor`

```sh
titan host doctor [--json]
```

One row per check, in three groups:

| Group | Rows |
|---|---|
| `product` | `active-work doctor --json`, `agent-chat doctor`, `titan-factory service check --json` |
| `cli` | presence and version of `active-work`, `agent-chat`, `titan-factory`, `claude`, `chezmoi`, `gh`, `git`, `node`, `pnpm` |
| `inventory` | presence of every path in the coordination design's section 2 inventory for this platform (`INVENTORY` in `src/host/inventory.ts`) |

- A row is `ok`, `warn`, `fail` or `missing`. A CLI that is not on PATH is `missing`; a
  product doctor that exits non-zero is `fail` with the product's own cause (the factory's
  `cause: message`, active-work's failing checks, agent-chat's last line). active-work
  warnings make its row `warn`.
- A version comes from `--version`. A CLI without one (`titan-factory`) falls back to the
  `package.json` beside its linked bin.
- For the three product CLIs, `expected` is the `version` in the checkout's `package.json`
  under `$TITAN_PROJECTS_ROOT` (default `~/projects`; the factory's is
  `titan-platform/products/factory`). When the linked bin differs, the row is `warn`
  "version mismatch": the stale linked bin a host can keep after a checkout moves on.
- An inventory row is a `stat`, never a read, so a secret's contents are never touched. Its
  detail names the design's categories: (a) code, (b) per-owner configuration, (c) secret,
  (d) per-host delta. A row marked darwin or linux appears on that platform only. An absent
  path is `missing`, or `warn` when the path only exists on some hosts or roles. A `*`
  segment, as in `~/.claude-profiles/*/settings.json`, gives one row per directory under it.
- Inventory paths under `~/projects`, `~/.agent-chat` and `~/.config` are looked up under
  `$TITAN_PROJECTS_ROOT`, `$AGENT_CHAT_HOME` and `$XDG_CONFIG_HOME` when those are set. Row
  ids keep the `~` form.
- The inventory leaves out runtime state (each host recreates it), the leak-guard term list
  (any command naming its path is denied), and the active-work and autonomy roots, which the
  product doctors check against their own configured paths.
- It exits 0 when every row is `ok` or `warn`, else 1. `--json` prints
  `{ host, platform, ok, rows: [{ id, group, status, detail, version?, expected? }] }`;
  `hostDoctorReportSchema` in `src/host/doctor.ts` is its schema.
- It never reads a secret and changes nothing.

## `titan config report`

```sh
titan config report [--json] [--host <name>]
titan config report --to https://<console-lan-name>:<port> --token-file <lan.token copy>
```

One row per config surface of the TP-3579 inventory that lives on every host: agent-chat's
`config.json`, `profiles/*.json`, `burndown.config.json`, `seat-watchdog.json`, `hooks.json` and
`ui.token` (under `$AGENT_CHAT_HOME`), the factory config (under `$XDG_CONFIG_HOME`), and
`settings.json` and `.claude.json` for `~/.claude` and every `~/.claude-profiles/*`.

- A row is facts about the file, never its values: `present`, `mode`, `mtime`, and for a file
  that is not secret `bytes` and `sha256`. `ui.token` and `.claude.json` are secret: they are
  stat'd and never opened. A report therefore cannot carry a value a file holds.
- Paths under home are shown `~`-relative, so two hosts' rows for one surface compare by name.
- `--host` defaults to this machine's short host name, lowercased.
- `--to` posts the report to the console's `config.report` over the LAN listener, with the
  token file's contents as the bearer. It must be `https`, and a redirect is refused. A
  self-signed console certificate needs `NODE_EXTRA_CA_CERTS`. The console stores the report and
  shows it in `config.hosts`; nothing in a report is ever applied, and a report older than 25
  hours shows as not reported.
- `--json` prints `{ schema: "titan-config-report/v1", host, platform, reportedAt, surfaces }`.

## `titan sessions`

```sh
titan sessions ls [--filter <words>] [--json]
titan sessions jump <session>
titan sessions mark <session> [edits]
titan sessions closed
titan sessions save <name> [--force] [--skip-agent-check]
titan sessions autosave [--install [--every <minutes>] | --uninstall]
titan sessions saves
titan sessions restore <name> [--dry-run] [--shells] [--skip-agent-check]
titan sessions resume <session> [--skip-agent-check]
titan sessions fork <session>
titan sessions panel
```

The Claude sessions running in iTerm2 on this Mac. `<session>` is a session id, a session name, or the
start of an id. One that matches several sessions is refused, with their ids.

- `ls` prints status, background work, name (`★` when starred), group, tags, age, pane and session id.
  - Status is `needs-you`, `working`, `done`, `error`, `idle` or `unknown`. `done` means the last
    turn finished, not that you have not seen it.
  - With no group set, the group column shows the git repo, and a worktree shows its main repo.
  - Age is the time since the status last changed.
  - Pane is `open`, `none` when no iTerm2 pane shows the session, or `unknown` when iTerm2 or `ps`
    could not be asked. A session inside tmux reads `none`.
  - `--filter` needs every word to match the name, group, folder, status, note or a tag. `#tag`
    matches one whole tag. `--json` prints `{ sessions: [...] }`, notes included.
- `jump` selects the pane and brings iTerm2 to the front. It exits 1 when there is no such pane or
  iTerm2 cannot be asked. It also records that you have looked at the session.
- `mark` takes `--group`, `--order`, `--star`, `--colour <#rrggbb>` and `--note`, each with a `--no-`
  form that clears it, and `--tag` and `--untag`, which repeat. It also marks a recently closed session.
  The colour is stored; it does not recolour the tab.
- `closed` lists sessions that ended in the last week, newest first. Nothing runs in the background, so
  a session is listed only if `ls`, `jump`, `mark` or `closed` saw it running, and its time is when it was
  first found gone.

`ls`, `jump`, `mark` and `closed` first record what is running and carry marks onto a session made by
`/branch`, a fork or `/clear`. They stop with exit 70 on an unreadable pid file, because skipping it
would record a running session as closed. Marks are in
`~/Library/Application Support/titan-sessions/marks.sqlite3`, readable by you only. Off macOS every
command exits 2 and writes nothing. Control characters in names, notes and paths are never printed.

### Browser panel

`titan sessions panel` serves a page with the same list, and jump and fork, until you stop it with Ctrl-C.

- It prints the path of a file, not the address. The address is in
  `~/Library/Application Support/titan-sessions/panel.url`, readable by you only. Paste it into a browser.
  Anyone who has the address can read the list and use jump and fork while the panel runs.
- Each start picks a new port and a new 128-bit token, so an old address stops working. A second panel
  replaces the file, and both keep running with the same marks. Stopping a panel removes the file only if
  it still holds that panel's address. A killed panel leaves its file behind, with an address that no
  longer works.
- It listens on `127.0.0.1` only, with no option to change that. It refuses a request whose `Host` or
  `Origin` is not its own, and an action without an `Origin`. An unknown path and a wrong token get the same 404.
- An internal error is printed in the terminal. The page is told only that something went wrong.

### Save and restore

- `save` writes every open window, tab and pane to
  `~/Library/Application Support/titan-sessions/saves/<name>.json`, readable by you only, with each
  session's id, account, directory and marks. It exits 1 and writes nothing when the name is taken
  (unless `--force`) or iTerm2 cannot be asked. A running session that no pane shows, such as one inside
  tmux, is named on stderr and not saved.
- `autosave` saves the open layout once, as `autosave-<time>`, which `saves` lists and `restore` opens.
  It runs once per call. Nothing schedules it until you ask for that with `--install`.
  - `--install` adds a launchd agent for your user, `dev.hjewkes.titan-sessions-autosave`, that runs it now, at
    login and every 5 minutes, or every `--every <minutes>` (1 to 1440). Running it again changes nothing,
    or replaces the agent when something differs. `--uninstall` removes the agent and keeps the saves.
  - macOS may ask once whether the job may control iTerm2. Until you allow it, scheduled runs save nothing.
  - A scheduled run that exits 1 is not retried early; the next one starts on the interval.
    `~/Library/Application Support/titan-sessions/autosave.log` holds only the last run's output.
  - The agent keeps the paths of node, titan and agent-chat, and `CLAUDE_CONFIG_DIRS` and
    `CLAUDE_PROFILE_ROOT`, as they were at install. Install again when one of them changes.
  - It writes nothing when the layout is the same as in the newest autosave.
  - It exits 1 and writes nothing when iTerm2 or the agent roster cannot be asked, no pane is open, or no
    pane holds a Claude session. There is no `--skip-agent-check`.
  - It keeps the newest 10, and also the last one from before iTerm2 last started, so small layouts after
    a reboot cannot push out the good one. It never removes a named save or a file it cannot read, and
    removes nothing when `ps` cannot say when iTerm2 started.
  - `save` refuses names that start with `autosave-`.
- `saves` lists the saves, newest first.
- `restore` prints its plan, then opens new windows and runs `claude --resume` in each pane, in the saved
  directory and account. `--dry-run` stops after the plan. It never touches an open pane.
  - It skips, with the reason, a session that is already running or was opened in the last minute, and one
    whose transcript, directory or account is gone. For an agent-chat agent it prints the
    `agent-chat agent resume` line instead.
  - Plain shells and remote panes open only with `--shells`, and then on every restore. A remote pane
    becomes a shell that says what was there.
  - `unknown` in the result means iTerm2 gave no clear answer, so the pane may be open. It is not tried
    again. Any failed or unknown pane makes the exit code 1.
  - Saved marks go only onto a session that has none now.
- `resume` reopens one recently closed session in a new window, with the same checks.
- `fork` opens a copy of a running or recently closed session with `--fork-session`.

Limits: splits are rebuilt from pane sizes, so they are approximate. A new tab gets the launcher's own
colour, not the session's mark.

When agent-chat is installed but cannot be asked which sessions are its agents, resuming one as a plain
session could run its conversation twice. So `restore` skips every session with "agent roster
unavailable", and `resume`, `save` and `autosave` exit 1 (a save only when a pane holds a session, and it writes
nothing). `--skip-agent-check`, which `autosave` does not take, warns and goes on instead. Without agent-chat installed there is nothing to
check, and `fork` never needs to, because a fork gets its own id.

## What it deliberately does not do

- It does not run as a daemon. A scheduler starts it each minute.
- It does not prune or rewrite the store.
- It does not import from `products/factory`. It reads the factory over loopback HTTP and
  its pid file.

## Gotchas

- Every self-row counter runs from process start, so node's own startup is part of the
  cost. A oneshot pays that startup every minute, so it is the real cost.
- The self row is measured just before the write, so the write itself is not in it.
- A pid file that is missing while the port answers is a `fail`: a stranger's 200 on the
  port must not read as up.

## Where it came from

New in TP-1651. It replaces a Mac-only shell stopgap that wrote JSONL rows and was never
installed on the factory host.
