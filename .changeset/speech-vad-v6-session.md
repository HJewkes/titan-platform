---
"@titan-design/speech-vad": minor
---

Add a Silero VAD v6.3 session: `createSileroVad({ version: "v6", modelPath })` threads the `[2,1,128]` state and carries the last 64 samples of each frame into the next model input. Without `version`, `createSileroVad` still builds the v4 session. The segmenter and its defaults are unchanged.
