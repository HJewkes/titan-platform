# speech-keyword

**Tier 1.** No titan dependencies. Optional peer: `sherpa-onnx-node` 2.0.4. Private: consumed
from this workspace, not published to npm.

## The problem it solves

A wake phrase heard by a speech recogniser costs a full transcription for every utterance, and
a text match on that transcript only fires after the utterance ends. A small streaming keyword
spotter hears the phrase as it is spoken, for a fraction of the compute. A speaker check adds
a second gate: does this voice match the enrolled one.

`sherpa-onnx-node` runs both kinds of model, but its keyword spotter wants each phrase written
in the model's own subword tokens, and its embedder returns a raw vector. `speech-keyword` takes
plain phrases and tokenises them with the model's own `bpe.model`. It also adds cosine scoring and
an enrolment that weights each utterance equally.

## When to reach for it

- You stream 16 kHz audio and want a hit when one of a list of phrases is spoken:
  `keywordSpotter`. Vet a phrase list first with `tokeniseKeywords`.
- You compare voices: `speakerEmbedder` for one embedding per utterance, `enrol` to build a
  reference from several utterances, `cosine` to score a new one against it.

Reach elsewhere for transcripts and transcript scoring (`speech-stt`) and for replaying clips
and scoring a run (`media-replay`).

## Example

Verified against `sherpa-onnx-node` 2.0.4 with `sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01`.

```ts
import { cosine, enrol, keywordSpotter, speakerEmbedder } from "@titan-design/speech-keyword";

const spotter = await keywordSpotter({ modelDir, keywords: ["light up", "lovely child"], threshold: 0.25 });
for (const frame of frames) {
  for (const hit of spotter.accept(frame)) console.log(hit.phrase, hit.startTime);
}
const tail = spotter.flush(); // ends the clip; the next accept starts a new one

const embedder = await speakerEmbedder({ modelPath: speakerModelPath });
const reference = enrol(enrolmentClips.map((clip) => embedder.embed(clip)));
const score = cosine(reference, embedder.embed(candidate));
```

## API

- `keywordSpotter({ modelDir, keywords, threshold?, score?, quantized?, sampleRate?, numThreads? })`
  opens a spotter with one stream. `accept(samples)` returns the hits completed by those samples,
  each `{ phrase, startTime, tokens }`. `flush()` decodes a 0.4 s silent tail, ends the stream and
  starts a new one. `reset()` starts a new stream without decoding. `keywords` lists the phrases
  with their tokens. `threshold` and `score` map to the addon's `keywordsThreshold` (default 0.25,
  higher fires less) and `keywordsScore` (default 1.0, higher fires more).
- `tokeniseKeywords(modelDir, phrases)` returns `{ phrase, tokens, unknown }` per distinct phrase.
- `speakerEmbedder({ modelPath, sampleRate?, numThreads? })` returns `{ dim, embed(samples) }`.
- `cosine(a, b)` is in [-1, 1], and 0 when either vector is all zeros.
- `enrol(embeddings)` is the mean of the L2-normalised embeddings.

## What it deliberately does not do

- It owns no phrases, thresholds or enrolment protocol. Those belong to the caller's rule files.
- It fetches no models. The caller downloads and pins them.
- It does not resample or decode audio. Pass mono float PCM at the model's rate.

## Gotchas

- The tokeniser reads the SentencePiece model in the model directory and runs unigram Viterbi
  over its piece scores, as the gigaspeech KWS model expects. A phrase with a character no piece
  covers is refused with the phrase and character named. Every phrase is upper-cased first.
- The addon keeps reporting a keyword until its stream is reset, so the spotter resets the stream
  after each hit. `startTime` is in seconds as the addon reports it.
- The addon is loaded on the first `keywordSpotter` or `speakerEmbedder` call, not at import, so
  the package imports where the native addon is missing. That first call throws with the install
  command.
- `embed` throws when the utterance is too short for the model to produce an embedding.
- `sherpa-onnx-node` and `onnxruntime-node` 1.21.0 have run one call each in the same Node
  process on Linux x64. That has not been checked on macOS.

## Where it came from

New, for the PX-11 speech benches: keyword false accepts per hour and speaker rejection.
