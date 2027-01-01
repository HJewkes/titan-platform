---
"@titan-design/session-analytics": minor
"@titan-design/active-work": patch
"@titan-design/session-miner": patch
---

`normalizeTimeBound` turns a `--since`/`--until` value into UTC ISO text, reads a zoneless timestamp as UTC and throws naming the flag on a bad value. `miner cost`, `miner outcomes` and the insight questions use it, so `miner cost` no longer compares an offset bound as text or accepts a bad one, and `miner outcomes` no longer reads a zoneless timestamp as local time. A value that does not start with `YYYY-MM-DD` is now rejected.
