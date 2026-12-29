---
"@titan-design/factory": patch
---

A configured `statusContexts` name that an Actions check run reports at the head is judged by that run, so `ci-wait` no longer waits out its ceiling on a green head for a commit status nobody posts (TP-7022).
