---
'@titan-design/active-work': patch
---

Workspace refresh now caches source bodies and task text by path, mtime and size, so a warm pass re-reads only the files that changed or are new (TP-6652).
