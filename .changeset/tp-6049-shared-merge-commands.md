---
"@titan-design/session-analytics": patch
---

The turn-action rules and the coordinator duty meter now read one merge-command list. The default rules classify `seat-merge` and `bin/merge` heads as `merge`, so the cost report counts them in `mechanicalShare`, and the meter's merge outcome now includes a `gh api` PUT on a pull's merge endpoint.
