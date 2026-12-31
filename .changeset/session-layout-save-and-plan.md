---
"@titan-design/session-layout": minor
"@titan-design/agent-surface": minor
---

New private package `session-layout`: the `titan-session-layout/v1` save-file schema, `buildSave`, and `planRestore`, which skips a session that is already live, a missing transcript, account or cwd, and an agent-chat agent, each with a reason. `readItermLayout()` in `agent-surface` now reports which tab of each window is `selected`.
