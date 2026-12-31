# @titan-design/session-layout

The save file for an iTerm2 layout of Claude sessions, the two pure functions around it, and
the store for what the user attached to each session.

- `sessionLayoutSchema` (zod) parses a `titan-session-layout/v1` file and refuses any other
  `schema` value, a dangling or repeated pane id, and ids or names that are unsafe in a command.
- `buildSave(input)` turns `readItermLayout()`'s answer, what runs in each pane, and the marks on
  each session into a save.
- `planRestore(save, facts)` says which panes to open and why each other pane is skipped.
- `openMarksStore(file)` keeps group, order, star, colour, note and tags per config dir and session
  id in one SQLite file, and lists recently closed sessions. It also keeps when each session was last looked at
  (`markLookedAt`, `lookedAt`). Several processes may use it at once.
- `sessionPredecessors(id, readTranscript)` names the sessions a `/branch`, fork or `/clear` came
  from, so `carry` can copy their marks onto the new id once.

Private, tier 2. It never runs AppleScript or starts a process, and the marks file is the only file
it opens: the caller gathers the facts and carries out the plan. Details are in `site/reference/session-layout.md`.

The feature set of the session layer this belongs to is credited to
[`graygt/iterm2-claude-tabs`](https://github.com/graygt/iterm2-claude-tabs). No code comes from it.
