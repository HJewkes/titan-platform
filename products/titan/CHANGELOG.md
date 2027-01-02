# @titan-design/titan

## 0.6.0

### Minor Changes

- be01e34: `titan heartbeat idle --idle <duration> --prompt <text> [--max <duration>] [--stop-cmd <command>]` wakes a Claude Code session once it has gone a set time without a turn, read from its own transcript tail, then exits with one wake line that carries its own re-arm command. It ends itself after `--lifetime` (default 115 min, under the 2 h background task cap) with a lapse line, so the harness never has to kill it. A session mid-turn is never woken, and every turn restarts the idle clock.
- 73be070: `titan sessions autosave --install [--every <minutes>]` adds a per-user launchd agent that runs autosave on an interval, 5 minutes by default, and `--uninstall` removes it. Installing twice leaves one agent.
- 719c658: `titan sessions autosave` saves the open iTerm2 layout once if it changed. It keeps the newest 10 autosaves and the last one from before iTerm2 restarted, and writes nothing when no pane holds a Claude session or when iTerm2 or the agent roster cannot be asked. `save` now refuses names that start with `autosave-`.
- 38951ce: New `titan sessions` group for the Claude sessions running in iTerm2 on a Mac. `ls` prints status, background work, name, group, tags, age and pane, with `--filter` and `--json`; `jump` focuses a session's pane; `mark` edits group, order, star, colour, note and tags; `closed` lists the sessions that ended in the last week. Off macOS each command exits 2 and writes nothing.
- e26dfbb: `titan sessions panel` serves the sessions panel to a browser on this Mac. It listens on 127.0.0.1 at a random port under a random path, keeps the address in a file only you can read, and refuses requests from other sites.
- 8661b7f: `titan sessions jump` records that you looked at the session, and carries marks and records running sessions as `ls` does. Jump and fork are now functions that the coming sessions panel shares with the CLI, and a snapshot service gives that panel its state while reading only the appended part of each transcript. Nothing serves the panel yet.
- ef41f1e: `titan sessions` can save and restore an iTerm2 layout. `save <name>` writes the open windows and their Claude sessions to a private file, `saves` lists them, and `restore <name>` opens new windows that resume each session under its own directory and account, or prints its plan with `--dry-run`. `resume` reopens a recently closed session and `fork` starts a copy of one. `planRestore` takes `{ shells: false }` to leave plain shells out, and `{ agentsUnknown: true }` to resume no session. When agent-chat is installed but cannot be asked, `restore` and `resume` reopen no session and `save` writes nothing, unless given `--skip-agent-check`.

### Patch Changes

- b6fbb98: Add the browser page for the coming `titan sessions panel`, built into `dist/panel`. No command serves it yet.
- 862d1ab: Add the view model and wire contract for the coming `titan sessions panel`. No command changes.
- 5c8299f: Export `profilesRoot(env, home)` from `@titan-design/anthropic-account/node` as the single resolver of the Claude profiles root, and use it in active-work, factory context-audit, session-miner friction transcripts and the titan config report. `CLAUDE_PROFILE_ROOT` now applies to all of them; a relative value is ignored.
- ea3b99f: Point the linux usage-refresh row at `anthropic-account install`.
- 3d2ddc8: `titan host doctor` looks up its `~/projects`, `~/.agent-chat` and `~/.config` inventory rows under `TITAN_PROJECTS_ROOT`, `AGENT_CHAT_HOME` and `XDG_CONFIG_HOME` when those are set.
- 1907590: `titan sessions mark` warns on stderr when it marks a running session, with no stored marks, whose transcript is unreadable or not written yet: marks from an earlier session will not be inherited later. The mark is still applied.
- 66f4cf3: `titan sessions autosave` no longer writes a new save when only the selected tab or a remote pane's title changed.
- 82b02a2: The sessions panel page no longer probes for eval while it loads, so its content security policy reports no violation.
- 5208b03: The sessions panel list no longer stops redrawing after a right-click or ctrl-click. Only a primary-button press holds redraws.
- 8e6738e: `titan sessions panel` now prints a failed session read in its terminal, once until the failure changes or a read succeeds. The page still shows only its generic line.
- Updated dependencies [d8294fb]
- Updated dependencies [45c8371]
- Updated dependencies [2a962cf]
- Updated dependencies [ecfd612]
- Updated dependencies [635b7a0]
- Updated dependencies [fa1053b]
- Updated dependencies [2a962cf]
- Updated dependencies [8a69e02]
- Updated dependencies [0de5073]
- Updated dependencies [f012a1b]
- Updated dependencies [e114f17]
- Updated dependencies [7b87daf]
- Updated dependencies [bbe129b]
- Updated dependencies [eb89eaf]
- Updated dependencies [bdf12cb]
- Updated dependencies [73be070]
- Updated dependencies [ecfd612]
- Updated dependencies [4dbe688]
- Updated dependencies [b7d8ace]
- Updated dependencies [0ca161b]
- Updated dependencies [20266a3]
- Updated dependencies [a56d49d]
- Updated dependencies [a411d70]
- Updated dependencies [ef41f1e]
- Updated dependencies [664b7b0]
- Updated dependencies [3f7a333]
- Updated dependencies [c99e96c]
- Updated dependencies [7890835]
- Updated dependencies [240a2fd]
- Updated dependencies [b937077]
- Updated dependencies [5c8299f]
- Updated dependencies [c759bad]
- Updated dependencies [e5d8d29]
- Updated dependencies [83ed2aa]
- Updated dependencies [3d19ff3]
- Updated dependencies [d6e2083]
- Updated dependencies [9710845]
- Updated dependencies [9486204]
- Updated dependencies [ae5eb48]
- Updated dependencies [88a2e58]
- Updated dependencies [2b28874]
- Updated dependencies [14360cc]
- Updated dependencies [7165390]
- Updated dependencies [4ab63eb]
- Updated dependencies [d458ecb]
- Updated dependencies [97c8e19]
- Updated dependencies [4d9dae4]
- Updated dependencies [845a401]
- Updated dependencies [d1aa2f5]
- Updated dependencies [15f0901]
- Updated dependencies [dcee235]
- Updated dependencies [edd49e2]
  - @titan-design/agent-dispatch@0.11.0
  - @titan-design/agent-surface@0.5.0
  - @titan-design/app-paths@0.2.0
  - @titan-design/session-read@0.18.0
  - @titan-design/daemon@0.10.0
  - @titan-design/service-supervisor@0.1.0
  - @titan-design/session-layout@0.1.0
  - @titan-design/anthropic-account@0.5.0
  - @titan-design/health@0.2.2

## 0.5.0

### Minor Changes

- 16f4b2a: titan versions the nightly restic backup as `scripts/host-backup.sh`, configured by `~/.config/titan/backup.env` (`RESTIC_REPOSITORY`, `RESTIC_PASSWORD_FILE`, `BACKUP_PATHS`, `BACKUP_EXCLUDES`, optional `BACKUP_MOUNT`), and renders its `titan-host-backup.service` and `.timer` (02:30, Persistent=true). Nothing installs them yet.
- 5d60052: `titan host services list [--json]` and `titan host services install --dry-run` print every host-owned scheduled job for this platform (backup, health sampler, usage refresh, memory sampler) with its source: rendered here, delegated to another installer, owned by chezmoi, or deferred to a named host-job task. On linux the dry run prints the backup service and timer with their target paths, any legacy `restic-nightly` unit found, and the `systemctl --user` commands; darwin renders nothing. `install` without `--dry-run` exits 2 and writes nothing.

### Patch Changes

- 12f75a6: Health target merging and the cost report build their results without type assertions. No behaviour change.
- 5390a34: titan imports the systemd escaping, PATH, unit-directory and node-path helpers from `@titan-design/daemon/service` and deletes its own copies. Rendered unit files are byte-identical, except that a node directory containing ":" now throws instead of writing a broken PATH.
- 6c8b003: `titan host services install` without `--dry-run` now installs the rendered backup units: it disables the legacy restic timer first, writes the units, reloads systemd and enables the titan backup timer, stopping at the first failing step.
- Updated dependencies [1ac0fa2]
- Updated dependencies [c8c02da]
- Updated dependencies [24f1577]
- Updated dependencies [6554538]
- Updated dependencies [c525f57]
- Updated dependencies [e52ea15]
- Updated dependencies [9dd8d1c]
- Updated dependencies [9b42150]
- Updated dependencies [90c93cf]
- Updated dependencies [00fb3ee]
- Updated dependencies [147ff5d]
  - @titan-design/daemon@0.9.0
  - @titan-design/health@0.2.1

## 0.4.0

### Minor Changes

- 336eeb1: Add `titan config report`: this host's config surfaces as file facts (present, mode, mtime, and size and sha256 for files that are not secret), never their values. `--to` deposits the report in the console's `config.report` over the LAN bearer.

## 0.3.2

### Patch Changes

- Updated dependencies [9b5d49f]
  - @titan-design/daemon@0.8.0

## 0.3.1

### Patch Changes

- f8acaee: Extract the systemd unit quoting helpers and the oneshot service and calendar timer renderers from
  the health sampler units into a shared `systemd/render` module, so host services can render their
  units the same way. The health sampler units render byte-identical output.
- Updated dependencies [448bcea]
- Updated dependencies [3fafd2e]
- Updated dependencies [8f37474]
  - @titan-design/daemon@0.7.0

## 0.3.0

### Minor Changes

- 6de2539: `titan host doctor` adds an `inventory` row group: a stat-only presence row for every path in
  the coordination design's section 2 inventory on the current platform, so secrets are checked
  without being read.

## 0.2.0

### Minor Changes

- 2c309ee: Add `titan host doctor [--json]`: runs the active-work, agent-chat and titan-factory doctors and
  reports presence and version for the product and tool CLIs, warning when a linked product CLI's
  version differs from its checkout's package.json.

## 0.1.0

### Minor Changes

- 397c086: Add `titan health install [--dry-run]` and `titan health uninstall`. Install renders the `titan-health-sample` oneshot service (Nice 10, idle IO, CPU and IO accounting) and its minutely timer (`AccuracySec=1s`, not persistent) into the systemd user directory, with `ExecStart` calling node and the titan bin by absolute path, then runs `daemon-reload` and `enable --now` on the timer. Uninstall disables the timer, removes both units and reloads. Both exit 2 on any platform but Linux.
- 1ae0cd9: Add the titan host CLI with `titan health sample`. One tick probes every target in parallel (by default the factory's loopback `/health`, with its pid file as identity and serve's restart counters copied into `observed`), adds a `self` row with the sampler's own CPU, fs blocks, context switches, max RSS and wall time, and stores all rows in one `appendSamples` call.
- b68d5a4: Add `titan health uptime`, `cost` and `import`. `uptime <target> --window 24h [--end] [--min] [--json]` reads the store read-only and reports up, down, unknown and missing slots, both up shares, the gaps (longest first in text), and the restart and unclean-start deltas of serve's own `/health` counters, flagging a counter that dropped as `counterReset` instead of a negative delta; `--min` exits 1 below the share. `cost` folds the sampler's self rows into ticks with mean and max wall time, CPU, fs blocks and context switches per tick, max RSS and the store size. `import <jsonl>` maps the shepherd-health stopgap rows to samples keyed by file name and raw line, so a re-import adds nothing; bad lines are counted and skipped.
