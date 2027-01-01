# @titan-design/titan

The titan host CLI. Private; never published. Bin: `titan`.

`titan health sample` takes one tick: it probes every target in parallel with `probeHttp`
from `@titan-design/health`, adds a `self` row with the sampler's own cost, and stores all
rows with one `appendSamples` call. It is meant to run as a oneshot once a minute; it starts
no daemon and makes no model or tool calls.

```sh
pnpm build
node products/titan/dist/bin.js health sample [--db <path>]
node products/titan/dist/bin.js health uptime factory --window 24h [--min 0.99] [--json]
node products/titan/dist/bin.js health cost --window 24h [--json]
node products/titan/dist/bin.js health import <stopgap.jsonl> [--target factory]
node products/titan/dist/bin.js host doctor [--json]
node products/titan/dist/bin.js host services list [--json]
node products/titan/dist/bin.js host services install [--dry-run]
node products/titan/dist/bin.js config report [--json] [--to <https console origin> --token-file <path>]
node products/titan/dist/bin.js heartbeat idle --idle 20m [--max 60m] [--lifetime 115m] --prompt <text> [--stop-cmd <command>] [--session <id>]
node products/titan/dist/bin.js sessions ls [--filter <words>] [--json]
node products/titan/dist/bin.js sessions jump <session>
node products/titan/dist/bin.js sessions mark <session> [--group <name>] [--order <n>] [--star] [--colour <#rrggbb>] [--note <text>] [--tag <tag>] [--untag <tag>]
node products/titan/dist/bin.js sessions closed
node products/titan/dist/bin.js sessions save <name> [--force] [--skip-agent-check]
node products/titan/dist/bin.js sessions autosave [--install [--every <minutes>] | --uninstall]
node products/titan/dist/bin.js sessions saves
node products/titan/dist/bin.js sessions restore <name> [--dry-run] [--shells] [--skip-agent-check]
node products/titan/dist/bin.js sessions resume <session> [--skip-agent-check]
node products/titan/dist/bin.js sessions fork <session>
```

`titan sessions` works on the Claude sessions running in iTerm2 on this Mac: `ls` lists them with
status, background work, group and tags, `jump` brings one's pane to the front, `mark` edits what is
attached to one, and `closed` lists those that ended in the last week. `save` keeps the open windows under a name,
`autosave` keeps the last 10 changed layouts and `autosave --install` has launchd run it on an interval,
`restore` reopens their sessions in new windows, `resume` reopens one closed session and `fork` opens
a copy of one. Marks live in
`~/Library/Application Support/titan-sessions/marks.sqlite3`. On any other platform each command
exits 2 and writes nothing.

`titan heartbeat idle` waits until a Claude Code session has gone `--idle` without a turn, read
from its transcript tail, then prints one wake line and exits; run it with Bash
`run_in_background` and `timeout: 7200000` so the exit wakes the session; it ends itself after `--lifetime` (default 115 min, under the 2 h background cap) with a re-arm line. A turn restarts the idle clock and a session
mid-turn is never woken. See the [idle heartbeat guide](../../site/guides/idle-heartbeat.md).

`titan config report` lists this host's config files as facts (present, mode, mtime, and for a
file that is not secret its size and sha256), never their values. `--to` deposits the report
in the console's `config.report` over the LAN bearer; the console only shows it.

`titan host doctor` runs `active-work doctor --json`, `agent-chat doctor` and `titan-factory
service check --json`, then checks each product and tool CLI is on PATH and reports its version.
A product CLI whose version differs from its checkout's `package.json` (under
`$TITAN_PROJECTS_ROOT`, default `~/projects`) is a `warn` row. It then stats every path in the
coordination design's inventory for this platform, secrets included, without reading any of
them; its `~/projects`, `~/.agent-chat` and `~/.config` paths follow `$TITAN_PROJECTS_ROOT`,
`$AGENT_CHAT_HOME` and `$XDG_CONFIG_HOME`. Any `fail` or `missing` row exits 1.

`titan host services list [--json]` prints every host-owned scheduled job for this platform
(backup, health sampler, usage refresh, memory sampler) and its source: `render` (titan renders
its systemd units), `delegate` (another installer owns it, whose commands the dry run prints),
`chezmoi` (the dotfiles own it), or `deferred` with the host-job task that will. Only the linux
backup renders; no darwin row does, so no launchd plist is ever produced.
`titan host services install --dry-run` prints each rendered unit with its target path under
`$XDG_CONFIG_HOME/systemd/user`, any legacy `restic-nightly` unit found there, and the
`systemctl --user` commands to run; with `--dry-run` it runs nothing and writes nothing. Without
`--dry-run` it installs the rendered units: it disables a legacy `restic-nightly.timer` when
present, writes the units, runs `daemon-reload` and enables `titan-host-backup.timer`, stopping
at the first failing step (exit 1, step named on stderr). If a step after the legacy disable
fails, no backup timer is enabled until you re-enable one by hand. Run it yourself.

The backup unit runs `scripts/host-backup.sh` from this checkout. The script sources
`$XDG_CONFIG_HOME/titan/backup.env` (default `~/.config`; or `$TITAN_BACKUP_ENV`) as bash:

```sh
RESTIC_REPOSITORY=/mnt/backup/restic
RESTIC_PASSWORD_FILE="$HOME/.config/restic/password"
BACKUP_PATHS=("$HOME/projects" "$HOME/.config")
BACKUP_EXCLUDES=(node_modules .cache)
BACKUP_MOUNT=/mnt/backup   # optional; the run exits 75 when it is not mounted
```

`titan health install [--dry-run]` writes `titan-health-sample.service` (a oneshot at
`Nice=10`, idle IO, CPU and IO accounting on) and `titan-health-sample.timer` (every wall-clock
minute, `AccuracySec=1s`) into `$XDG_CONFIG_HOME/systemd/user`, then runs `systemctl --user
daemon-reload` and `enable --now` on the timer. `ExecStart` calls node and this bin by the absolute
paths resolved at install time. `titan health uninstall` disables the timer and removes both
units. Both are safe to rerun. On any platform but Linux they exit 2 and write nothing.

`uptime` and `cost` open the store read-only. `import` is idempotent: each row is keyed by
the file name and the raw line, so importing the same file twice adds nothing.

Reference: [titan](https://hjewkes.github.io/titan-platform/reference/titan).

| File | Holds |
|---|---|
| `src/cli.ts` | the commander program; `bin.ts` runs it |
| `src/health/cli-health.ts` | the `titan health` group and `sample` |
| `src/health/targets.ts` | the default `factory` target and the `host.json` overlay |
| `src/health/sample-tick.ts` | one tick: probes, self row, one append |
| `src/health/units.ts` | the rendered service and timer, and the stable node path |
| `src/health/install.ts` | install and uninstall against the systemd user manager |
| `src/health/cli-install.ts` | `install` and `uninstall`, with the real `systemctl` |
| `src/health/cli-uptime.ts` | `uptime`, plus the window options and read-only store shared with `cost` |
| `src/health/cli-cost.ts` | `cost`: the self rows folded per tick, and the store size |
| `src/health/import-stopgap.ts` | `import`: stopgap JSONL rows mapped to samples with a dedup key |
| `src/host/cli-host.ts` | the `titan host` group and `doctor`, text and `--json` output |
| `src/host/doctor.ts` | the doctor rows and the report's zod schema |
| `src/host/inventory.ts` | the inventory paths, their categories and platforms, and the stat-only rows |
| `src/config/report.ts` | `titan config report`: the per-host surface facts and the `config.report` deposit client |
| `src/host/services/catalog.ts` | the per-platform job catalog and `planServices` |
| `src/host/services/cli-services.ts` | `titan host services list` and `install [--dry-run]` |
| `src/host/ports.ts` | the exec, readFile, stat, list and which ports, and the real ones |
| `src/health/self-cost.ts` | the `self` row from `process.cpuUsage()` and `process.resourceUsage()` |
| `src/sessions/cli-sessions.ts` | the `titan sessions` group: `ls`, `jump`, `mark` and `closed` |
| `src/sessions/cli-layouts.ts` | `save`, `autosave`, `saves`, `restore`, `resume` and `fork` |
| `src/sessions/actions.ts` | jump to one session and fork one; shared by the CLI and the panel |
| `src/sessions/capture.ts` | the save for what is open now, or a refusal when part of the answer is missing |
| `src/sessions/autosave.ts` | when an autosave is written, and which old ones are removed |
| `src/sessions/autosave-agent.ts` | the launchd agent that runs `autosave` on an interval: install and uninstall |
| `src/sessions/occupants.ts` | what runs in each pane: a session, an agent, a remote connection or a shell |
| `src/sessions/save-files.ts` | the save files: whole or not at all, owner-only, no silent replace |
| `src/sessions/restore.ts` | the facts a restore needs, its plan, and opening it once |
| `src/sessions/launch-files.ts` | the launch file each new pane reads, which also marks a session as just opened |
| `src/sessions/snapshot.ts` | the strict live read, and bringing the marks store up to date with it |
| `src/sessions/rows.ts` | one row per session: status, marks, repo and pane, in display order |
| `src/sessions/row-facts.ts` | group label, background badge, order and filter; browser-safe, shared with the panel |
| `src/sessions/panel/contract.ts` | the panel's state response and its jump and fork request bodies |
| `src/sessions/panel/snapshot-service.ts` | the panel's state, read on demand, and its jump and fork |
| `src/sessions/panel/pane-watch.ts` | which pane shows each session and which has the focus, asked of iTerm2 every 3 s at most |
| `src/sessions/panel/view-model.ts` | what the panel draws: groups, fork tree, unseen-done and recently closed |
| `src/sessions/panel/page/` | the panel's browser page, built to `dist/panel/` (`index.html`, `panel.css`, `panel.js`). Polls `state` and posts to `jump` and `fork`, all relative to its own URL |
| `src/sessions/cli-panel.ts` | `titan sessions panel`: starts the listener, writes the address file, and removes it on a stop signal |
| `src/sessions/panel/listener.ts` | the loopback listener: Host, Origin and path token checks, the body limit, and the routes |
| `src/sessions/panel/assets.ts` | the page's three files, read once at the start |
| `src/sessions/panel/url-file.ts` | the owner-only file that holds the panel's address |
| `src/sessions/transcript-tail.ts` | one session's status from its transcript, reading only what was appended |
| `src/sessions/live-transcripts.ts` | a tail per running session, and the sessions each one came from |
| `src/sessions/panes.ts` | the pid to tty to iTerm2 pane match |
| `src/sessions/text.ts` | control-character removal, ages and the column layout |
