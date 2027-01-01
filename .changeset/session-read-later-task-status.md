---
"@titan-design/session-read": patch
---

A later task status now replaces an earlier one in `parseTaskIntents` and `EventFolder`, so a transcript records the same status whether it is read in one pass or in several. A bare mention still never erases a known status.
