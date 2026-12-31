# @titan-design/agent-surface

Where a spawned agent is presented, and the launcher that starts it there. A surface is
headless (a detached child with discarded streams), an iTerm2 pane, tab or window placed
beside an anchor session by UUID, never by focus, or a window in a tmux session. Every
surface launches one fixed command supplied by the host; that command reads a launch plan
from disk, so a model-authored brief never reaches a command line or an AppleScript string.

Tier 1 of the titan-platform DAG, with no dependencies. Extracted from agent-chat's
`agents/surfaces/`, `run-agent.ts`, `launch-output.ts` and `pane-identity.ts` (TP-639).

## Library

```ts
import { surfaceFor, type Launcher } from "@titan-design/agent-surface";

const launcher: Launcher = {
  argv: id => [process.execPath, "/path/to/titan-agent-launch", `/state/agents/${id}/plan.json`],
  env: { STATE_HOME: "/state" },
  relaunchPath: id => `/state/agents/${id}/relaunch`,
};
const handle = await surfaceFor("iterm-pane", launcher, { anchor: process.env.ITERM_SESSION_ID }).launch(plan);
```

Placement is the host's decision, passed as options. `split: 'right' | 'below'` picks the
side of the anchor a pane's stack starts on. `maxInTab` turns a pane into a tab in the
anchor's window once the tab holds that many sessions. `tabWindow` (an iTerm2 window id)
opens a tab in that window with no anchor. An anchored launch reports `inTab`, the session
count of the anchor's tab, on its handle. `iterm-window` ignores all of them.

`tmux-window` is for a host with no iTerm2, such as a Linux factory server. It runs
`tmux new-window -d -t =fac: -n <title> '<launcher line>'` and records the window id (`@N`)
as `paneRef`; a missing session is started with `new-session`, with a notice. `tmuxSession`
overrides `fac` (a name with `:` or `.` is refused, as tmux would rename it) and `tmuxSocket` adds `-L <name>`. The window closes when the agent exits,
so the host infers that exit with `tmuxWindowPresent`. `close()` runs `kill-window` and then
re-lists the server's windows before it reports `closed: true`. A failed `kill-window` also counts as closed when that re-list shows the window gone (or no server running). Resume is an ordinary launch
into a new window. The line runs through the tmux server's `default-shell`, which must be a
POSIX shell, and tmux's own `remain-on-exit` must stay off.

`readItermLayout()` lists iTerm2's windows, tabs and sessions in order: each window's bounds,
which tab is `selected`, and each session's `uuid`, `tty`, `columns`, `rows`, `profileName` and `name`.
`focusItermSession(uuid)` selects one session, brings iTerm2 to the front and answers `"focused"`
or `"gone"`. `readFocusedItermSession()` returns the UUID of the pane the user is looking at, or `null`
when another app is in front. All three answer `undefined` when iTerm2 cannot be asked, and none starts it. How splits
nest inside a tab is not reported. `AGENT_SURFACE_LIVE_ITERM=1` runs their live test on a Mac; it takes focus.

`openItermLayout(layout, plans, launcher)` opens a saved layout in new windows and runs the launcher in
each pane. `layout.windows[].tabs[].root` is a pane (`{ pane, profileName? }`) or a split
(`{ split, children }`); `vertical` puts children side by side and `horizontal` stacks them. `plans` maps
each saved pane UUID to a `LaunchPlan` the host has already written to disk. It returns `opened` (`{ from, to }`
UUID pairs), `failed` and `unknown`. An `unknown` pane may be open, so do not simply retry it. It throws
`SurfaceRefused` when iTerm2 cannot be asked, closes nothing, and selects the window that was current before.

Limits: iTerm2 halves a pane on each split, so three equal columns come back as a half and two quarters,
and saved columns and rows are not applied. A pane too small to split is reported as `failed`. So is a pane whose profile
no longer exists. If another app was in front, iTerm2 may come forward and stay there.

`AppleScriptRunner`, `SpawnFn` and `ProcessProbe` are injectable, so the suites run on Linux.

## Command line

```sh
titan-agent-launch [--launcher-pid-env NAME] <plan.json>
```

Writes the pane title (and, in iTerm, the tab colour and badge), then execs `plan.bin` with
`plan.args`, `plan.env` over its own environment, `plan.unsetEnv` deleted, and its own pid in
`NAME` (default `TITAN_AGENT_LAUNCHER_PID`). A headless plan's `stdin` is the brief. The
stderr tail goes to `stderr-tail.txt` beside the plan. It exits the way the agent did; 64 is
a usage error and 66 an unreadable plan.

The bin execs `plan.bin` as written and inherits its environment unscrubbed. A host that
resolves `claude` or scrubs secrets calls `runLaunchPlan(plan, { resolveBin, baseEnv })` instead (`runAgent` is its deprecated alias). `onSpawn(child)` is called once, right after
spawn and before the brief is written, for a host that attaches its own handlers to the child; a throw aborts the launch (the child is killed).
The launcher forwards SIGTERM, SIGINT and SIGHUP to the agent, logging one stderr line per signal and one for the agent's exit.
Two cases are logged but not forwarded. On an interactive surface (a plan with no `stdin`) SIGINT is skipped, because the terminal already delivers it to the agent's foreground process group. On an iTerm surface (a surface name starting `iterm`) SIGHUP is skipped for an interactive plan, because the job-control shell in front of the launcher passes the hangup on to the agent's group. Under tmux the launcher is the session leader and nothing else signals the agent, so SIGHUP is still forwarded there.
