---
"@titan-design/agent-dispatch": minor
---

TP-6009: `retireAtReport` keeps a tree that a held burndown claim still reads, and keeps an agent that is being parked or whose process is still connected. Breaking: `ReportRetirePort` now requires `treeHold`, `presence` and `parking`, the same members `MergedRetirePort` has, so a host that implements the port must add them.
