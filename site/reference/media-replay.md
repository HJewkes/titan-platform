# media-replay

**Tier 1.** No titan dependencies. Private: consumed from this workspace, not published to npm.

## The problem it solves

A bench that replays recorded or generated media into a speech or vision pipeline needs three
things before it can score anything: a manifest that says what each clip is, where it came from
and under which licence; a way to find and prove the clip's bytes on any host; and audio helpers
that build test clips with labels that are exact by construction. Without them, each product
writes its own manifest shape, trusts whatever file sits at a path, and derives turn labels from
an engine's word timings, which drift.

`media-replay` adds the corpus manifest schemas, a sha256 content-addressed blob store, and the
DSP that mixes noise at a measured SNR and joins phrases with exact gaps.

## When to reach for it

- You keep a versioned set of audio or video clips for a bench and need every clip to carry a
  hash, a format, a source recipe or URL, a licence and labels: `ClipSchema`, `ManifestSchema`,
  `parseManifest`.
- You store clips by content and want to check a host's copy: `clipPath`, `verifyClip`,
  `sha256File`.
- You build test audio: `mixAtSnr` for noise at a known SNR, `concatWithGaps` for multi-phrase
  turns with sample-exact `turns` labels, `speechBounds` to trim, `toInt16` and `toFloat` for
  the int16 PCM a capture device delivers.

Reach elsewhere for speech-specific work: `speech-stt` holds the `Audio` type, resampling and
transcript scoring, `speech-tts` holds WAV encode and decode.

## Example

```ts
import { concatWithGaps, mixAtSnr, toInt16 } from "@titan-design/media-replay";

const { audio, turns } = concatWithGaps(
  [{ audio: phraseA, gapAfterMs: 600 }, { audio: phraseB }],
  16_000,
);
// turns[0].end === "pause", turns[1].end === "complete"; times in integer microseconds.
const { audio: noisy, scale } = mixAtSnr(audio, noiseBed, 5);
const pcm = toInt16(noisy);
```

## Schemas

Every time is an integer count of microseconds from clip start, named `t_us`, `t0_us` and
`t1_us`, so a clip maps onto a session clock by one offset.

- `ClipSchema`: `id`, `set`, `kind` (`audio`, `video` or `av`), `sha256`, `bytes`, `ext`,
  `format` (`sampleRate`, `channels`, `durationUs`, or `width`, `height`, `fps`, `durationUs`),
  `source`, `licence` and `labels`.
- `source` is one of `generated` (`recipe`, `params`, `inputs` hashes, `tools` versions),
  `public` (`url`, `upstreamId`, `revision`, `retrieved`) or `pulled` (`url`, `range`,
  `retrieved`, and `local: true`, which is required).
- `licence` is required on every clip: `spdx` (an SPDX id or a named non-SPDX licence), `url`,
  `readOn`, `attribution`.
- `LabelsSchema`: optional `transcript`, `words`, `turns` (`end` is `complete` or `pause`),
  clip-level `endpoint`, `terms`, `snrDb`, `noise` (`class`, `clipId`), `speaker`, `addressed`
  and `events`.
- `ManifestSchema` is `{ version: 1, clips }`; `parseManifest` also rejects duplicate clip ids.
- `ReplayEventSchema`: `kind` (`frame`, `partial`, `final`, `endpoint`, `wake`, `vad`, `note`),
  `clip_t_us`, `host_ns` (a bigint written as decimal digits) and `attrs`.

## What it deliberately does not do

- It decodes no media. Callers bring float PCM; WAV lives in `speech-tts`.
- It holds no corpus, no SNR grid and no thresholds. Those are a product's rule files.
- It does not fetch or sync blobs between hosts.

## Gotchas

- `mixAtSnr` measures both powers only over `speechBounds` of the speech, so silent padding does
  not bias the SNR. It throws on silent speech or silent noise rather than returning a mix at an
  undefined SNR.
- The clipping guard scales the whole mix, speech and noise together, to a 0.99 peak and returns
  the factor as `scale`; the SNR is unchanged, the absolute level is not.
- `concatWithGaps` labels each part's whole buffer. Trim a part with `speechBounds` first if it
  carries leading or trailing silence of its own.
- `verifyClip` returns `{ ok: false, reason }` for a missing, short or corrupt blob; it throws
  only on an unexpected file system error.

## Where it came from

New. The corpus and replay-harness work needed it, and nothing in the catalog covered manifest
schemas, a content-addressed file store or SNR mixing.
