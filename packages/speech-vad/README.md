# @titan-design/speech-vad

A Silero v4 voice activity session over `onnxruntime-node` and a hysteresis speech segmenter
over its per-frame probabilities.

Tier 1 of the titan-platform DAG. May import only packages in the same tier or below; the
`package-layers` rule in `.codewatch/check.json` enforces this in CI.

Private: consumed from this workspace, not published to npm. The reference page is
`site/reference/speech-vad.md`.

No model ships with the package. The caller fetches Silero v4 `silero_vad.onnx` (MIT,
1,807,522 bytes) and passes its path as `modelPath`.

## Smoke check

```sh
SPEECH_VAD_SMOKE_MODEL=<silero_vad.onnx> SPEECH_VAD_SMOKE_ORIGINAL=<original vad.ts> \
  pnpm vitest run silero-v4.smoke
```

Without `SPEECH_VAD_SMOKE_MODEL` the smoke file skips, as it does in CI. Without
`SPEECH_VAD_SMOKE_ORIGINAL` only the real-model contract cases run.
