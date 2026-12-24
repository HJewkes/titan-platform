---
"@titan-design/perception": minor
---

Score VAD false onsets and recall over the segments the row's own segmenter keeps, replayed over the logged chunk probabilities; the per-frame figures stay as separately named columns. Replace the bench row silero-v6.3-tuned (a per-frame 0.99 threshold) with silero-v6.3-min400 (0.9/0.6, 400 ms minimum speech).
