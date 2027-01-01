---
"@titan-design/decider": patch
---

`isExcluded` now compares human-only initiative names the way `route` does, ignoring case, spaces, `-` and `_`, so a row spelled differently from the policy entry no longer enters the ledger.
