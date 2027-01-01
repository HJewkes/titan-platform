---
"@titan-design/code-graph": patch
---

`gitTreeSource` now skips a committed virtualenv (a directory below the indexed root that holds `pyvenv.cfg`) in `listFiles`, as a working-tree walk does.
