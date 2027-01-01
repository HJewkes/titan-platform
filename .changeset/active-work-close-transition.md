---
"@titan-design/active-work": patch
---

Closing an already-done task with `task done` or `task edit <id> status done` now keeps its `done_at` instead of moving it to now, so a second close no longer delays archiving or shifts throughput dates. `task done --reason` still records the reason.
