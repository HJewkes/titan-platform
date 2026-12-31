---
"@titan-design/session-layout": minor
---

The marks store records when each session was last looked at: `markLookedAt` only moves the time forward, and `lookedAt` reads it. The time is dropped with the closed session after a week. An existing marks file is upgraded in place.
