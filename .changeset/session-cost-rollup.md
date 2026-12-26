---
"@titan-design/session-graph": minor
---

Materialize per-session cost in a `session_cost` table (migration 18). `rollupSessions` rewrites the rows for the sessions it rolls up, and for every session holding a copy of one of their requests. Purging a transcript or backfilling its audit facet does the same for the sessions it affects, and replacing the price table re-derives every row.
