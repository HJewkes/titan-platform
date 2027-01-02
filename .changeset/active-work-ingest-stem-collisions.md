---
'@titan-design/active-work': patch
---

Ingesting sources whose file stems collide (`notes.md`, `notes.txt`) now writes each to its own
file under `sources/extracted` instead of overwriting the earlier one.
