---
"@titan-design/agent-dispatch": patch
---

A worktree whose only leftover is a code-graph index can still be released when that index holds rows in code-graph's new `co_change_window` and `co_change_pair` tables, which re-indexing rebuilds.
