---
"@titan-design/factory": minor
---

`pnpm registry:closure` prints `delta <step>@<12 hex>` for each fact step a change moves: a hash over the change's own added and removed lines in that step's import closure, which stays the same when main moves the closure. It is a notice only and decides nothing yet.
