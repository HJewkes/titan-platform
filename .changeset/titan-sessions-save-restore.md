---
"@titan-design/titan": minor
"@titan-design/session-layout": minor
---

`titan sessions` can save and restore an iTerm2 layout. `save <name>` writes the open windows and their Claude sessions to a private file, `saves` lists them, and `restore <name>` opens new windows that resume each session under its own directory and account, or prints its plan with `--dry-run`. `resume` reopens a recently closed session and `fork` starts a copy of one. `planRestore` takes `{ shells: false }` to leave plain shells out, and `{ agentsUnknown: true }` to resume no session. When agent-chat is installed but cannot be asked, `restore` and `resume` reopen no session and `save` writes nothing, unless given `--skip-agent-check`.
