---
"@titan-design/session-read": minor
---

Add `LiveSessionClassifier` to `@titan-design/session-read/live`: `observe(lines)` takes only the transcript lines appended since the last call, and `read(session, now)` gives the same `state` and `background` as `classifyLiveSession`, plus `restedAt`, when the session came to rest. `classifyLiveSession` now wraps it.
