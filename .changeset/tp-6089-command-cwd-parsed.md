---
'@titan-design/session-read': patch
---

`commandCwd` reads the `git -C` directory and the leading `cd` target from parsed commands, so `git -C` inside a quoted message or a heredoc body no longer sets the cwd.
