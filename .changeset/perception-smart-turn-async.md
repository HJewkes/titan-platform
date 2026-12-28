---
"@titan-design/perception": patch
---

Run the `smart-turn` pipeline's model in its own process, so a prediction no longer delays the audio frames behind it in a real-time run. A stale answer, one that arrives after speech resumed, is noted as `discarded` and never closes the turn; each note now also carries `handover_ms`, the round trip beyond the model's own `inference_ms`.
