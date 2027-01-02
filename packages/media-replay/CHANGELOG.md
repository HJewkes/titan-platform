# @titan-design/media-replay

## 0.1.0

### Minor Changes

- 2bda4c5: Add `transcriptLatency`, `vadScore` and `keywordScore`. `scoreClip` reports them as the optional
  `transcript`, `vad` and `keyword` fields and takes `vadThreshold` and `keywordWindowUs`.
- 7a620f7: End-of-turn classifier scoring reads the pipeline's own decisions: `scoreClip` predicts a clip complete from its last `note` with a boolean `attrs.complete` (exported as `classifierDecisions`), never from an `endpoint`, since a fallback timer or the appended tail silence closes every clip. `keywordScore` matches a `wake` that names no phrase against any labelled keyword in its window, and takes `listensFor`: labels of other phrases leave `spoken`, and an unmatched wake inside one is counted in the new `otherPhraseWakes` rather than as a false accept. `ScoreClipOptions.keywordPhrases` passes the list through.
- a3ceac0: Add the replay harness. `paceFrames` delivers merged audio and video frames on a start-anchored schedule with per-frame lateness and a silent tail; `pcmReadable` turns the audio into an int16 LE stream; `runReplay` drives a pipeline and logs `ReplayEvent`s as JSONL (`writeEventLog`, `readEventLog`); `scoreTurnEnds`, `wakesPerHour`, `latencyStats`, `scoreClip` and `endpointClassifierScore` score a run against clip labels, using `wordErrorRate` and `termRecall` from `@titan-design/speech-stt`.
- 35b1f0b: Add acoustic loopback scoring: `alignLag` (FFT cross-correlation with sub-sample peak
  interpolation), `clockMap` (affine fit of a recording's sample clock against host time),
  `echoScore` (ERLE, residual level and speech-like share, split at warm-up) and `bargeInScore`
  (missed ducks and stops with Wilson intervals, duck and stop latency, false ducks and stops per
  minute with an upper bound).
- 305eb67: New private package: `ClipSchema`, `LabelsSchema`, `ManifestSchema`, `ReplayEventSchema` and `parseManifest` for a licence-carrying media corpus with times in integer microseconds; `clipPath`, `sha256File` and `verifyClip` for a sha256 content-addressed blob store; and `mixAtSnr`, `concatWithGaps`, `speechBounds`, `toInt16` and `toFloat` for building test audio with exact labels.

### Patch Changes

- 612ee7f: `keywordScore` no longer drops a keyword label with no phrase from `spoken` when `listensFor` is set (it was read as the phrase "undefined"); such a label is answered by any wake.
- 7216d2c: `ClipSchema` now keeps both the audio and video format fields of an `av` clip, rejects a `video` clip with an audio-only format, and rejects word and turn labels whose `t1_us` is before `t0_us`.
- bb34b62: The barge-in score's Wilson interval now comes from `@titan-design/evidence/stats` instead of a local copy.
- Updated dependencies [4d92774]
- Updated dependencies [37bd17f]
  - @titan-design/speech-stt@0.2.0
  - @titan-design/evidence@0.6.0
