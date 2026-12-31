---
"@titan-design/active-work": patch
---

`plan intent import-messages` holds a file lock while it reads, filters and appends, so concurrent imports write each message id once (TP-6721).
