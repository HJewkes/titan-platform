---
"titan-console": minor
---

`titan-console inbox file` takes an optional `byRec: { topic, spend, guarded }` on a deposit, and a `round.json` may carry the same declaration for the whole round. A malformed declaration is refused; without one the question waits for the owner.
