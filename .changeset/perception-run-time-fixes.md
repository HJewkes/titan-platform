---
"@titan-design/perception": minor
---

Add `replay run --tail-ms` and a params row's `run.tailSilenceUs` (4 s for `smart-turn-200`, past its 3.0 s fallback); run every whisper row, `text-keyword` included, through one `whisper-cli` helper on the pinned whisper.cpp v1.9.6 build; end resource sampling normally when a sidecar has already exited; run each real-model smoke file in its own process so they can run together.
