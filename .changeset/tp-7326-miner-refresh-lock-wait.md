---
"@titan-design/active-work": patch
---

`active-work miner refresh` now waits about 40 minutes for the refresh lock, up from about 4, so a long index pass in `active-work mcp serve` no longer fails it with "Lock file is already being held". Requests served by the daemon keep the shorter wait.
