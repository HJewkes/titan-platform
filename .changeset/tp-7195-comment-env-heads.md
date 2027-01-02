---
'@titan-design/session-read': patch
---

`splitCommands` and `splitPipelines` skip shell comments, and `commandHeads` reads past a quoted env assignment such as `A="x y"` to the program it runs. `EXTRACT_VERSION` is now 11, so stored audit facets re-extract.
