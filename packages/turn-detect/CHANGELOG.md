# @titan-design/turn-detect

## 0.1.0

### Minor Changes

- 6f19411: New private package: `smartTurn({ modelPath })` loads the Smart Turn v3 end-of-turn classifier, and `predict(samples16k)` returns `{ probability, complete }` for the last 8 s of 16 kHz audio, left-padded and normalised as the upstream Python extractor does. `loadWhisperFeatures` and `loadOrtSession` load transformers.js and onnxruntime-node as optional peers; both can be injected.
