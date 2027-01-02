---
"@titan-design/session-analytics": minor
---

New `@titan-design/session-analytics/recall` subpath: `resolveLineage(ports, subject)` lists an agent's sessions oldest first across spawns, resumes, teleports and named predecessors, each with its transcript path and compaction byte offsets, and `formatCitation` and `parseCitation` handle `t:<session8>:L<line>` and `e:<event id>`.
