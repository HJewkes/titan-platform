---
"@titan-design/perception": minor
---

Add `bench tts --engine <kokoro|sherpa-kokoro|pocket>`: replies from `bench/replies.json` fed at 50 tokens per second, split into sentences as they close, and timed to first audio, with underruns, RTF and cold load per engine. `bench/models.json` gains pinned sherpa Kokoro v1.1 and Pocket TTS rows.
