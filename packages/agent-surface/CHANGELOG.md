# @titan-design/agent-surface

## 0.5.0

### Minor Changes

- ecfd612: Add `readFocusedItermSession`, which returns the UUID of the iTerm2 session the user is looking at, `null` when another app is in front, and `undefined` when iTerm2 cannot be asked.
- 635b7a0: `readItermLayout()` returns iTerm2's windows, tabs and sessions in order, with each window's bounds and each session's uuid, tty, columns, rows, profile name and name. `focusItermSession(uuid)` selects one session and answers `"focused"` or `"gone"`. Both answer `undefined` when iTerm2 cannot be asked.
- fa1053b: `openItermLayout(layout, plans, launcher)` opens a saved layout in new iTerm2 windows, with its tabs and splits, and runs the launcher in each pane. It returns old-to-new session UUID pairs, reports a pane that failed or may have opened and still opens the rest, puts focus back, and closes nothing. `AppleScriptRunner` takes an optional second parameter, the arguments for the script's `on run argv`.
- 2a962cf: Export the launcher entry point as `runLaunchPlan`, so it no longer shares a name with `runAgent` in `@titan-design/agent`. `runAgent` stays as a deprecated alias.
- b7d8ace: New private package `session-layout`: the `titan-session-layout/v1` save-file schema, `buildSave`, and `planRestore`, which skips a session that is already live, a missing transcript, account or cwd, and an agent-chat agent, each with a reason. `readItermLayout()` in `agent-surface` now reports which tab of each window is `selected`.

### Patch Changes

- 3d19ff3: Stop exporting symbols used only inside their own file; no public API change.

## 0.4.0

### Minor Changes

- 5685769: `RunAgentOptions` gains `onSpawn?: (child: ChildProcess) => void`, called once right after the agent is spawned and before the brief is written. Nothing changes when it is absent.
- 23e27a2: `runAgent` forwards SIGTERM, SIGINT and SIGHUP to the agent and logs one stderr line per signal (time, agent, signal, ppid, pgid) and one line with the agent's exit code and signal. A throwing `onSpawn` now kills the child and rethrows. An interactive launch logs SIGINT without forwarding it, since the terminal already delivers it.

### Patch Changes

- fdce494: An iTerm2 launch whose running-probe times out or fails now refuses with a message naming the osascript timeout, instead of claiming iTerm2 is not running.
- cfc432e: An iTerm launch no longer forwards SIGHUP to the child, because the `zsh -lic` in front of the launcher already passes the hangup to the child's process group. tmux and headless launches still forward it: there the launcher is the session leader or has no terminal, and nothing else signals the child.
- 9b42150: Use the shared `isRecord`, `isObjectLike` and `errorCode` from `@titan-design/rpc-protocol/narrow` in place of local copies. Behaviour is unchanged.
- 572fec0: README fixes only: the agent-surface README says when the launcher skips SIGINT and SIGHUP, and the review-burden docs name `git diff -M --numstat -z` as the bin input.
- 29a4da7: Burn down the typed-lint baseline for agent-surface. `readLaunchPlan` now checks the plan's optional fields (`env`, `title`, `surface`, `unsetEnv`, `stdin`) instead of casting the parsed JSON, and subprocess errors are narrowed rather than cast.
- 0100482: Add `@titan-design/agent-protocol/wire`: zod schemas and types for agent-chat's spawn, resume, retire, agents and surface frames, and the profile, launch and roster records they carry. agent-surface gains a test that pins its `SURFACE_NAMES` to the wire copy.
- Updated dependencies [5edd38d]
  - @titan-design/rpc-protocol@0.4.0

## 0.3.1

### Patch Changes

- bedc96f: State the launch check's rule for a pane whose tty stays empty: it counts as absent once the deadline passes. The header comment and the reference page's Gotchas now say so, and a regression test pins it. No behaviour change.

## 0.3.0

### Minor Changes

- 6d2b5e5: Add a `tmux-window` surface for a host with no iTerm2. It opens a detached window named for the plan in the tmux session `fac` (option `tmuxSession`, socket via `tmuxSocket`) running the fixed launcher line, starts the session when it is missing, and closes with `kill-window` followed by a re-read of the server's windows before reporting `closed: true`. `tmuxWindowPresent` lets a host see an agent's window exit. `surfaceFor` now routes every surface name explicitly and refuses an unknown one with `SurfaceRefused`, so no name falls through to AppleScript.

### Patch Changes

- 98943f9: `close()` on a tmux window that already exited now reports `closed: true` instead of failing, and a `tmuxSession` containing `:` or `.` is refused, since tmux would rename it.

## 0.2.1

### Patch Changes

- 3fe6707: Point the docs at `runAgent` with `harness: "claude-print"` instead of `runClaudePrint` for bounded `claude -p` runs.

## 0.2.0

### Minor Changes

- c52b38f: Add iTerm placement options: `split: 'right' | 'below'` picks the side of the anchor a pane's stack starts on, `maxInTab` opens a tab in the anchor's window once the tab is full, and `tabWindow` opens a tab in a window named by id with no anchor session. An anchored launch reports `inTab`, the session count of the anchor's tab, on its `LaunchHandle`. `iterm-window` and callers that pass none of these behave as before.

### Patch Changes

- b631bc7: Time out the iTerm `osascript` calls (10 s) and the launch-check `ps` call (5 s) with `SIGKILL`, so an Automation prompt or a wedged iTerm2 no longer blocks surface open and close forever. A timeout reads as unknown, never present or gone.

## 0.1.0

### Minor Changes

- af604d5: New package: headless and iTerm2 agent surfaces with an injected launcher argv, the launch check, pane title and colour escapes, the stderr tail and login diagnosis, and the `titan-agent-launch` bin that execs a launch plan. Extracted from agent-chat.
