---
"@titan-design/owner-queue": minor
---

Add the by-recommendation schemas. `byRecFactsSchema` requires every fact about a question and refuses a missing, unknown or malformed one. `byRecPolicySchema` (`titan/auto-by-rec-policy@1`) takes mode `off` or `shadow` and an `afterHours` of at least 24. `byRecRowSchema` (`titan/auto-by-rec@1`) is the log row, attributed to `BY_REC_RESOLVER`. Nothing decides or answers by recommendation yet.
