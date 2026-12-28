---
"@titan-design/factory": patch
---

A post-merge main CI read that finds no completed main run containing the merge no longer opens a `main-ci-timeout` owner gate. It tells the repo's seat (`sh-main-notice`) and keeps reading main with backoff for 24 hours from the first start, across serve restarts (`sh-main-ci-late`), closing the watch on a green main commit containing the merge. A repo with `statusContexts` takes its merged PR head's green required contexts as main CI when the merge commit records the head's tree, the repo names no main-only contexts, and nothing at the merge commit failed or is unfinished. Runs recorded on the old gate still replay it (TP-2400 b).
