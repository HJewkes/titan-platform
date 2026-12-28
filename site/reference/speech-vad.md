# speech-vad

**Tier 1.** No titan dependencies. Depends on `onnxruntime-node` 1.21.0, the version the
workspace already installs through transformers.js. Private: consumed from this workspace, not
published to npm.

## The problem it solves

A speech pipeline needs to know when someone is talking before it can transcribe, close a turn
or score an endpointer. Silero VAD gives a speech probability per short frame, but its ONNX
graph takes a recurrent state that the caller must thread from one call to the next, and a raw
probability stream still has to be cut into utterances without clipping onsets or closing on
every short pause.

`speech-vad` adds Silero v4 and v6.3 sessions that own that state (and, for v6.3, the audio
context carried between frames), and a pure segmenter that turns the probability stream into
one PCM buffer per utterance.

## When to reach for it

- You have 16 kHz mono int16 PCM and want a speech probability per 512-sample (32 ms) frame:
  `createSileroVad({ modelPath })`, then `await vad.process(frame)` for each frame in order.
  Pass `version: "v6"` when `modelPath` holds the Silero v6.3 graph; the default is v4.
- You want utterances from those probabilities: `new SpeechSegmenter(opts)`, then
  `push(prob, framePcm)` per frame; it returns the finished utterance on the frame that closes
  it, else `null`. `flush()` closes an open one.

Reach elsewhere for transcription (`speech-stt`) and for scoring a VAD run against labelled
turns (`media-replay`).

## Example

```ts
import { createSileroVad, SpeechSegmenter, VAD_FRAME_SAMPLES } from "@titan-design/speech-vad";

const vad = createSileroVad({ modelPath: "/models/silero_vad.onnx" });
const segmenter = new SpeechSegmenter();
for (let off = 0; off + VAD_FRAME_SAMPLES <= pcm.length; off += VAD_FRAME_SAMPLES) {
  const frame = pcm.subarray(off, off + VAD_FRAME_SAMPLES);
  const prob = await vad.process(frame);
  const utterance = segmenter.push(prob, Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength));
  if (utterance) handle(utterance);
}
```

## Session

- Model contract (Silero v4 LSTM): inputs `input` float32 `[1,512]`, `sr` int64 scalar 16000,
  `h` and `c` float32 `[2,1,64]`; outputs `output` `[1,1]`, `hn` and `cn` `[2,1,64]`. Each call
  feeds the previous call's `hn`/`cn` back in as `h`/`c`; `reset()` zeroes them.
- int16 samples are divided by 32768.
- `process` rejects a frame that is not exactly `VAD_FRAME_SAMPLES` (512) long.

### v6.3 (`version: "v6"`)

- Model contract (Silero v6.3, read from the upstream `OnnxWrapper` at tag `v6.3` and the
  graph itself): inputs `input` float32 `[1,576]`, `state` float32 `[2,1,128]`, `sr` int64
  scalar 16000; outputs `output` `[1,1]` and `stateN` `[2,1,128]`.
- The 576 samples are the last 64 samples of the previous model input followed by the 512 of
  this frame. That 64-sample context is what lets the graph see across frame boundaries: a
  session that drops it still runs and still returns probabilities, just worse ones.
- Each call feeds the previous `stateN` back in as `state`; `reset()` zeroes both the state and
  the context.
- The segmenter defaults were set for v4. v6.3 is reported to be slightly stricter at the same
  threshold, so its thresholds are a bench question, not a changed default.

## Segmenter defaults

| Option | Default | Meaning |
| --- | --- | --- |
| `enterThreshold` | 0.5 | probability that starts speech |
| `exitThreshold` | 0.35 | below this, a frame inside speech counts as silence |
| `hangoverMs` | 400 | trailing silence that closes an utterance |
| `minSpeechMs` | 200 | shorter utterances are discarded |
| `maxSegmentMs` | 12000 | force-close at this length (pre-roll excluded) |
| `preRollMs` | 200 | audio kept from before onset and prepended |
| `frameMs` | from the frame's byte length | duration of one pushed frame |

The emitted buffer is pre-roll plus speech, with the trailing hangover silence trimmed.

## What it deliberately does not do

- It ships and fetches no model. The caller resolves `modelPath`.
- It supports Silero at 16 kHz only; the v6.3 graph also takes 8 kHz (256-sample frames, 32
  samples of context), which no caller needs yet.
- It reads no microphone and resamples nothing.

## Gotchas

- `process` is async because `onnxruntime-node` has no synchronous run. Await each frame before
  sending the next: two calls in flight read the same state.
- The native module is imported, and the model loaded, on the first `process` call, not at
  `createSileroVad`. A missing model or binary surfaces there, and a failed load is cached: a
  later call rejects with the same error.
- Two vitest thread workers loading `onnxruntime-node` at the same time abort the process, so
  the real-model smoke checks for both versions live in one file, `silero-v4.smoke.test.ts`.

## Where it came from

Ported unchanged from an existing private listener, with its tests. The only change is that the
model path is an option supplied by the caller instead of a directory walk and an environment
variable.
