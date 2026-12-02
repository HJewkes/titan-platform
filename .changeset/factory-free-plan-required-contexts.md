---
"@titan-design/factory": patch
---

When GitHub refuses a repo's rules read on the free plan, treat the repo's configured `shepherd.repos.<repo>.statusContexts` as its required contexts, so the merge-evidence gate and the coordinator's evidence read judge them instead of failing closed. Readable rules, empty or not, and repos with no configured contexts are unchanged; each fallback is logged.
