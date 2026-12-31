---
"@titan-design/factory": minor
---

`titan-factory serve` now closes open low-severity `follow-up:*` tasks once a day, 28 days after they were created, with a note naming the expiry rule. It keeps a task whose source is `incident` or that an unclosed task names as its parent or dep.
