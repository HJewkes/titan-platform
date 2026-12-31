---
"@titan-design/session-graph": patch
---

A session whose stored `execution_phase` is still in flight is no longer offered to the origin resolver once a resolution lands 30 days or more after its last activity, so a ledger row stuck in `recovery_required` stops being asked about on every pass. It is offered again if its transcript grows.
