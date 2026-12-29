---
"@titan-design/factory": patch
---

Shepherd's main CI read after a merge now survives a restart. Its wait counts from the step's first start, a red is held for an hour from when its runs finished, and main is reported unread only after a completed read of the commit being followed, with up to ten more polls when the last one failed (TP-2400, TP-6999).
