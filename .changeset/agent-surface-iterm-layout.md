---
"@titan-design/agent-surface": minor
---

`readItermLayout()` returns iTerm2's windows, tabs and sessions in order, with each window's bounds and each session's uuid, tty, columns, rows, profile name and name. `focusItermSession(uuid)` selects one session and answers `"focused"` or `"gone"`. Both answer `undefined` when iTerm2 cannot be asked.
