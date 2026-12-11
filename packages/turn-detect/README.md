# @titan-design/turn-detect

End-of-turn detection from audio: the Smart Turn v3 classifier over `onnxruntime-node`, with its Whisper
log-mel front end built on transformers.js. No Python. Private: consumed from this workspace.

```ts
import { smartTurn } from "@titan-design/turn-detect";

const detector = await smartTurn({ modelPath: "models/smart-turn-v3.2-cpu.onnx" });
const { probability, complete } = await detector.predict(samples16k);
```

`samples16k` is mono 16 kHz float audio. Only the last 8 s are read; a shorter input is left-padded with
zeros, normalised to zero mean and unit variance over the whole window, and turned into 80 x 800 log-mel
features. `complete` is `probability > threshold` (default 0.5, Smart Turn's own cut).

Both runtimes are optional peers: install `@huggingface/transformers` and `onnxruntime-node`, or inject
`loadFeatures` and `loadSession` yourself. The model is not bundled; fetch `smart-turn-v3.2-cpu.onnx` from the
`pipecat-ai/smart-turn-v3` model repository (BSD-2-Clause).

## Smoke check

`src/smart-turn.smoke.test.ts` scores the perception corpus's `st-eot` set with the real model and compares
accuracy with the published figure for human recordings (the `human_5` row). It is skipped unless both directories are set:

```sh
TITAN_TEST_HOST_STATE=1 PERCEPTION_MODEL_DIR=<model dir> PERCEPTION_CORPUS_DIR=<corpus root> \
  pnpm vitest run smart-turn.smoke
```
