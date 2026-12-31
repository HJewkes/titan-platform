---
"@titan-design/code-graph": minor
---

`indexPaths` stores change coupling per churn window: the file pairs that share at least `coChangeMinCount` commits (default 2) and the window's distinct author count. `getCoChange(store, snapshotId, window)` reads them, and returns null for a window the snapshot never measured. Migration 5 adds the `co_change_window` and `co_change_pair` tables, so an older build refuses a database this one opened. `INDEX_VERSION` moves to 0.38.0, so the first index after upgrading is a full one.
