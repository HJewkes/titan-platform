---
"@titan-design/code-graph": patch
---

`computePartitionQuality` with `resolveBarrels: true` now keeps an import of a barrel that re-exports nothing, including one reached through another barrel, and counts it against that barrel's package. Those imports were dropped before.
