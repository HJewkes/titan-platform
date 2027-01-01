---
"@titan-design/active-work": patch
---

`active-work migrate --apply` now runs on a schema v2 root and stamps v3. It refuses a v3 root instead of stamping it v4 without the worktree move.
