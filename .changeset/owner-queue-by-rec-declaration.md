---
"@titan-design/owner-queue": minor
---

A deposit may declare `byRec: { topic, spend, guarded }`, the asker's statement of what the question touches, and the filed `OwnerItem` carries it. All three fields are required once it is given, and an unknown topic is refused. A deposit without it files as before and waits for the owner. `byRecDeclarationSchema` is exported.
