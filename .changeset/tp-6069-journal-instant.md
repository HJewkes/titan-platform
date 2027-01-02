---
"@titan-design/session-analytics": minor
"@titan-design/factory": patch
"@titan-design/active-work": patch
---

Export `journalInstant`, the parser for seat journal timestamps (no offset reads as UTC). `miner outcomes` now reads a zoneless `ts` in `dispatch.jsonl` as UTC instead of host local time.
