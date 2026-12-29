---
"@titan-design/owner-queue": minor
---

An answer by class `asker` or `automation` closes only its own item. `recheck` never drops or flags another item on an `automation` answer, as it already did for `asker`, and `consolidate` no longer lets either class add a `shipBlockedBy` entry or replace the owner's change request.
