---
"@titan-design/session-read": minor
---

Add `classifyLiveSession` to `@titan-design/session-read/live`: it reads a live session as needs-you, working, done, error, idle or unknown, and counts the background agents, shells and loops it left running. A status never captured from a real session reads unknown. `LiveClaudeSession` gains `waitingFor` and `startedAt`.
