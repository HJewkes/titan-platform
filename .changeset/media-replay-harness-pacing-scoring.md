---
"@titan-design/media-replay": minor
---

Add the replay harness. `paceFrames` delivers merged audio and video frames on a start-anchored schedule with per-frame lateness and a silent tail; `pcmReadable` turns the audio into an int16 LE stream; `runReplay` drives a pipeline and logs `ReplayEvent`s as JSONL (`writeEventLog`, `readEventLog`); `scoreTurnEnds`, `wakesPerHour`, `latencyStats`, `scoreClip` and `endpointClassifierScore` score a run against clip labels, using `wordErrorRate` and `termRecall` from `@titan-design/speech-stt`.
