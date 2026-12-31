---
"@titan-design/factory": patch
---

Recording a check candidate no longer overwrites a stored `check_candidates` row that cannot be read (TP-6578). The row stays as it is, a `shepherd:` warning names its repo, PR, head and class key, and the other candidates of the verdict are still written; the step's `recorded` counts only the written ones. The table's `since` now returns `{ rows, skipped }`, where `skipped` counts the rows it could not read.
