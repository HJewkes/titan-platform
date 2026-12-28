---
"@titan-design/perception": patch
---

Fail instead of hanging when a child dies or goes silent: `sherpa-stt` and `moonshine` flushes reject once the decoder worker exits, a Smart Turn prediction times out after 30 s, and `rig run` fails a take whose probe exits or stalls, stopping its witness and owner players and restoring the volume. `rig capture-cost` errors now carry stderr written after the child's exit.
