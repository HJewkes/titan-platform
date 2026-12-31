---
"@titan-design/session-analytics": patch
"@titan-design/session-miner": patch
---

The liveness and blocked-flow reports no longer print the list-price caveat, since neither shows a dollar figure. Their `--json` data from `titan-miner insights` now omits `caveat`; every other question keeps it.
