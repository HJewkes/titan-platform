# @titan-design/speech-vad

## 0.1.0

### Minor Changes

- 8d4a666: New private package: `createSileroVad({ modelPath })`, a Silero v4 voice activity session over `onnxruntime-node` 1.21.0 that returns a speech probability per 512-sample 16 kHz int16 frame and carries the LSTM state between frames, and `SpeechSegmenter`, which turns per-frame probabilities and PCM into utterance buffers (enter 0.5, exit 0.35, hangover 400 ms, minimum speech 200 ms, cap 12 s, pre-roll 200 ms). Ported unchanged from an existing private listener; the model path is now supplied by the caller.
- 612ee7f: `SpeechSegmenter` exposes `speaking`, true from an onset until its segment closes, so a caller replaying probabilities can tell where each segment started.
- 9d4803e: Add a Silero VAD v6.3 session: `createSileroVad({ version: "v6", modelPath })` threads the `[2,1,128]` state and carries the last 64 samples of each frame into the next model input. Without `version`, `createSileroVad` still builds the v4 session. The segmenter and its defaults are unchanged.

### Patch Changes

- 2983425: Name Silero v6.3 beside v4 in the package description and capability entry.
