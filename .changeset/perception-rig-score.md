---
"@titan-design/perception": minor
---

Add the rig's barge-in detector (Silero plus the stop-word spotter, with VAD rows in `rig/bargein.json`), wire it into `rig run`, and add `rig score`, which turns a run's takes into barge-in latency, misses, false barge-ins, residual echo and near-end level, as numbers and take ids only.
