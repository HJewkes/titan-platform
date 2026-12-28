---
"titan-console": minor
---

An hourly deposit by-rec sweep in the console daemon answers an open owner deposit with its recommended option once the owner has left it silent for 24 h (or its own `onSilence apply-default afterHours`), attributed to auto-by-rec. With no policy file it runs in shadow and only logs would-resolve rows to `auto-by-rec.jsonl`; automation answers read back as `decided` and are ledgered as the decider's, not the owner's (TP-6774). It answers only deposits in the owner's own consolidated queue at the live heads, counts the wait from when each was last visible there, and skips the pass when any source of that queue has a gap. It skips a deposit of a human-only initiative, or any deposit while that list is unknown.
