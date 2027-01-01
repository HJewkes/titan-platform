---
'@titan-design/session-read': patch
---

A `NotebookEdit` call now records a file and a `touched` edge, and a legacy `Task` call now records a `subagent` event and a `spawned` edge. Audit signals are unchanged and `EXTRACT_VERSION` is not bumped, so transcripts already indexed do not gain the new rows.
