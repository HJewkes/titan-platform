---
"@titan-design/perception": minor
---

Add the `rig-replies` and `owner-sim` corpus sets for the loopback rig, stored at 24 kHz through a per-set `sampleRates` field in `voices.json` (16 kHz stays the default). Owner clips carry their kind and speech onset and end; replay refuses clips that are not 16 kHz. `rig/takes.json` now draws replies and owner clips from these sets.
