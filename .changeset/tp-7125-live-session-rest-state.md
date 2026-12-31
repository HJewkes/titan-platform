---
"@titan-design/session-read": patch
---

`classifyLiveSession` no longer reads `done` or `error` from a turn that ran before the process started, such as in a resumed session, or from a turn that was interrupted: both read `idle`. A one-shot cron job now counts as a loop until its scheduled time.
