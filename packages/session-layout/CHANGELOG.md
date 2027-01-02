# @titan-design/session-layout

## 0.1.0

### Minor Changes

- ecfd612: The marks store records when each session was last looked at: `markLookedAt` only moves the time forward, and `lookedAt` reads it. The time is dropped with the closed session after a week. An existing marks file is upgraded in place.
- 4dbe688: New marks store: `openMarksStore(file)` keeps group, order, star, colour, note and tags per config dir and session id in SQLite, safe for several processes at once, and lists recently closed sessions newest first. `sessionPredecessors` reads which session a `/branch`, fork or `/clear` came from, so marks are carried onto the new session id once.
- b7d8ace: New private package `session-layout`: the `titan-session-layout/v1` save-file schema, `buildSave`, and `planRestore`, which skips a session that is already live, a missing transcript, account or cwd, and an agent-chat agent, each with a reason. `readItermLayout()` in `agent-surface` now reports which tab of each window is `selected`.
- ef41f1e: `titan sessions` can save and restore an iTerm2 layout. `save <name>` writes the open windows and their Claude sessions to a private file, `saves` lists them, and `restore <name>` opens new windows that resume each session under its own directory and account, or prints its plan with `--dry-run`. `resume` reopens a recently closed session and `fork` starts a copy of one. `planRestore` takes `{ shells: false }` to leave plain shells out, and `{ agentsUnknown: true }` to resume no session. When agent-chat is installed but cannot be asked, `restore` and `resume` reopen no session and `save` writes nothing, unless given `--skip-agent-check`.

### Patch Changes

- Updated dependencies [ecfd612]
- Updated dependencies [635b7a0]
- Updated dependencies [fa1053b]
- Updated dependencies [2a962cf]
- Updated dependencies [0de5073]
- Updated dependencies [beff4cb]
- Updated dependencies [f012a1b]
- Updated dependencies [bbe129b]
- Updated dependencies [b7d8ace]
- Updated dependencies [0ca161b]
- Updated dependencies [20266a3]
- Updated dependencies [a56d49d]
- Updated dependencies [67dd3fc]
- Updated dependencies [c55981b]
- Updated dependencies [a87852f]
- Updated dependencies [6e78e9d]
- Updated dependencies [664b7b0]
- Updated dependencies [3f7a333]
- Updated dependencies [b937077]
- Updated dependencies [83ed2aa]
- Updated dependencies [3d19ff3]
- Updated dependencies [ae5eb48]
- Updated dependencies [88a2e58]
- Updated dependencies [2b28874]
- Updated dependencies [7165390]
- Updated dependencies [4ab63eb]
- Updated dependencies [d458ecb]
- Updated dependencies [97c8e19]
- Updated dependencies [4d9dae4]
- Updated dependencies [edd49e2]
  - @titan-design/agent-surface@0.5.0
  - @titan-design/session-read@0.18.0
  - @titan-design/store-sqlite@0.6.0
