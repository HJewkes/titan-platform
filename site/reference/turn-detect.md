# turn-detect

**Tier 1.** No titan dependencies. Private: consumed from this workspace, not published to npm.

## The problem it solves

A voice agent that waits for a fixed stretch of silence either cuts a speaker off mid-thought or
answers late. Smart Turn v3 is a small open classifier (a Whisper Tiny encoder with a linear head,
8 MB as int8 ONNX) that reads the last 8 s of audio and says whether the turn sounds finished. Its
reference code is Python. `turn-detect` runs it from TypeScript: the Whisper log-mel front end comes
from transformers.js, the graph runs on `onnxruntime-node`, and the windowing and normalisation that
the Python feature extractor does are written out here.

## When to reach for it

- A silence or VAD endpoint fires and you want a second opinion before replying:
  `smartTurn({ modelPath })`, then `predict(samples16k)`.
- You bench end-of-turn models and need Smart Turn as a candidate with the upstream front end.

Use `speech-stt` for transcripts and `media-replay` to replay and score a corpus.

## Example

Verified against `smart-turn-v3.2-cpu.onnx`, transformers.js 3.8.1 and onnxruntime-node 1.21.0.

```ts
import { smartTurn } from "@titan-design/turn-detect";

const detector = await smartTurn({ modelPath: "models/smart-turn-v3.2-cpu.onnx" });
const { probability, complete } = await detector.predict(samples16k);
```

Tests inject `loadFeatures` and `loadSession` to run without either runtime.

## What it deliberately does not do

- It does not detect speech or silence. Call it when a VAD reports a pause.
- It does not fetch or bundle the model. The caller passes a path.
- It does not resample. Input is mono 16 kHz float.

## Gotchas

- Only the last 8 s are read. A shorter input is left-padded with zeros, and the zero-mean,
  unit-variance normalisation runs over the padded window, padding included, as the Python
  extractor does when given an already padded array.
- The smoke test compares accuracy on the perception corpus's 200 human `st-eot` clips with the
  published human-recording row (96.02), but at n = 200 that gate cannot detect a wrong front end
  (right-padding scored 93.0, no normalisation 96.5), so the left-padding and normalisation unit
  tests are the real guard.
- `complete` is `probability > threshold`, strictly. A probability equal to the threshold is not
  complete.
- `@huggingface/transformers` and `onnxruntime-node` are optional peers. A missing one fails at
  `smartTurn()` with the install command in the message, not at import.

## Where it came from

New for the perception speech benches. The model and its reference inference code are
`pipecat-ai/smart-turn` (BSD-2-Clause); this package ports the inference path only.
