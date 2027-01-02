---
"@titan-design/session-analytics": minor
---

`@titan-design/session-analytics/recall` gains a search index over one agent's lineage. `openLineageIndex(file)` and `refreshLineageIndex(index, lineage, ports)` keep it up to date, reading only what was added since the last refresh. `recall(index, { query, about, generation, limit })` returns cited quotes read back from the transcripts and the event log, and `neighbours(index, hit, k)` returns the lines around one. The index file stores no text.
