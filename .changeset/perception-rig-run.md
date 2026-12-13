---
"@titan-design/perception": minor
---

Add `rig run`, which drives the native audio probe over its framed pipe protocol, plays replies with a simulated owner clip at seeded onsets, feeds the mic (or AEC3's output) to an injected barge-in detector, and stores each take's reference, mic, witness, log and stream indices under `$PERCEPTION_PRIVATE_DIR`. The run refuses a private root inside a git work tree or a refused folder, a run over the disk cap, battery power, or a default output other than the named speakers. Rule files `rig/takes.json`, `rig/volumes.json` and `rig/storage.json` hold the take list, volumes and storage limits.
