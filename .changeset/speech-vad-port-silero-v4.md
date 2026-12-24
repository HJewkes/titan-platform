---
"@titan-design/speech-vad": minor
---

New private package: `createSileroVad({ modelPath })`, a Silero v4 voice activity session over `onnxruntime-node` 1.21.0 that returns a speech probability per 512-sample 16 kHz int16 frame and carries the LSTM state between frames, and `SpeechSegmenter`, which turns per-frame probabilities and PCM into utterance buffers (enter 0.5, exit 0.35, hangover 400 ms, minimum speech 200 ms, cap 12 s, pre-roll 200 ms). Ported unchanged from an existing private listener; the model path is now supplied by the caller.
