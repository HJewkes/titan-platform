---
'@titan-design/active-work': patch
---

Context mode now reads a hit's span text from the file the winning span belongs to, not from the first row filed under its ref. Search and related hits carry that file as `spanFile`.
