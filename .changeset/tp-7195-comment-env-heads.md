---
'@titan-design/session-read': patch
---

`splitCommands` and `splitPipelines` skip shell comments, and `commandHeads` reads past a quoted env assignment such as `A="x y"` to the program it runs.
