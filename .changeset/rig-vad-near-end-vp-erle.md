---
"@titan-design/perception": minor
---

rig run takes `--vad` and records the detector's VAD row in every take; rig run schedules owner-only takes; rig score reads the VAD row from the takes, and with `--bypass` reports near-end attenuation against the none run and VP ERLE from the witness scaled by the bypass gain, in its own labelled row.
