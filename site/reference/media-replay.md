# media-replay

**Tier 1.** Depends on `@titan-design/speech-stt` for transcript scoring. Private: consumed from this workspace, not published to npm.

## The problem it solves

A bench that replays recorded or generated media into a speech or vision pipeline needs three
things before it can score anything: a manifest that says what each clip is, where it came from
and under which licence; a way to find and prove the clip's bytes on any host; and audio helpers
that build test clips with labels that are exact by construction. Without them, each product
writes its own manifest shape, trusts whatever file sits at a path, and derives turn labels from
an engine's word timings, which drift.

`media-replay` adds the corpus manifest schemas, a sha256 content-addressed blob store, and the
DSP that mixes noise at a measured SNR and joins phrases with exact gaps. On top of those it
replays a clip into a pipeline at real-time pace, logs what the pipeline decides, and scores
the log against the clip's labels.

## When to reach for it

- You keep a versioned set of audio or video clips for a bench and need every clip to carry a
  hash, a format, a source recipe or URL, a licence and labels: `ClipSchema`, `ManifestSchema`,
  `parseManifest`.
- You store clips by content and want to check a host's copy: `clipPath`, `verifyClip`,
  `sha256File`.
- You build test audio: `mixAtSnr` for noise at a known SNR, `concatWithGaps` for multi-phrase
  turns with sample-exact `turns` labels, `speechBounds` to trim, `toInt16` and `toFloat` for
  the int16 PCM a capture device delivers.

- You replay a clip into a speech or vision pipeline: `paceFrames` for 20 ms frames on a
  real-time schedule, `pcmReadable` for a capture-shaped byte stream, `runReplay` to drive a
  pipeline and collect its events, `writeEventLog` and `readEventLog` for the JSONL log.
- You score a run: `scoreTurnEnds`, `wakesPerHour`, `latencyStats`, `scoreClip` per clip and
  `endpointClassifierScore` over many clips' clip-level endpoint outcomes.
- You bench speech parts: `transcriptLatency` for a recogniser, `vadScore` for a voice activity
  detector, `keywordScore` for a keyword spotter.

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

Replaying a clip and scoring it:

```ts
import { runReplay, scoreClip, latencyStats } from "@titan-design/media-replay";

const run = await runReplay({
  clip,
  tracks: { audio: { samples, sampleRate: 16_000 } },
  realtime: false,
  logPath: "run.jsonl",
  pipeline: (emit) => ({
    push: (frame) => { if (endpointer.feed(frame)) emit("endpoint"); },
    flush: () => emit("final", { text: recogniser.text() }),
  }),
});
const score = scoreClip(clip, run.events, { matchWindowUs: 200_000 });
const latency = latencyStats(score.turnEnds?.latencyMs ?? []);
```

## Replay and scoring

- `paceFrames(tracks, { frameUs, tailSilenceUs, clock, sleep, realtime })` yields audio frames
  (320 samples at 16 kHz for the default 20 ms) and grey video frames in `t_us` order, audio
  first on a tie. Each frame is scheduled at the run's start plus its `t_us`, never from the
  previous wake, and carries `scheduled_ns`, `host_ns` and `lateness_ns`. `tailSilenceUs`
  (default 1.5 s) appends silent frames marked `tail`. `realtime: false` never sleeps and
  reports zero lateness. `clock` and `sleep` default to `process.hrtime.bigint` and a timer.
- `runReplay` logs one `frame` event per frame (`attrs.track`, `index`, `lateness_ns`) before
  pushing it, then whatever the pipeline emits. An emitted event takes the clip time of the
  latest frame pushed and the host clock at the call.
- `scoreTurnEnds(turns, events, { matchWindowUs })`: a `complete` turn is a hit when the first
  endpoint at or after `t1_us - matchWindowUs` lies before the next turn starts; an endpoint in
  the gap after a `pause` turn is an early close. Latency is signed, in milliseconds: the
  endpoint's `host_ns` minus that of the audio frame that carried `t1_us`.
- `wakesPerHour(events, durationUs, addressed)` rates every `wake`; on a clip labelled
  `addressed: false` all of them are false wakes.
- `latencyStats(values)` returns linear-interpolated `p10`, `p50`, `p90`, `p95` and `n`.
- `scoreClip(clip, events, { matchWindowUs, terms })` joins the `final` events' `attrs.text`
  and scores it for WER and term recall, then turn ends, wakes and, for a clip-level `endpoint`
  label, a `tp`/`fp`/`fn`/`tn` outcome (predicted is the last classifier decision, below). `matchWindowUs`
  defaults to 200 ms.
- `transcriptLatency(clip, events)`: `firstPartialMs` is the first `partial` minus the frame that
  carried `turns[0].t0_us`; `finalMs` is the last `final` minus the frame that carried the last
  turn's `t1_us`. Signed milliseconds of `host_ns`. A latency with no event or frame is omitted,
  and with neither, or no labelled turns, the result is `undefined`.
- `vadScore(turns, events, { threshold })` reads `vad` events' `attrs.p`; a frame at or above
  `threshold` is speech and one whose clip time lies in a turn span is labelled speech. It gives
  `speechRecall`, `falseSpeechRate` and their frame counts, `falseOnsets` (rises outside every
  span, not frames) over `nonSpeechHours`, and `endDelayMs`: clip time from each `t1_us` to the
  first frame below threshold before the next turn.
- `keywordScore(labelEvents, events, { windowUs, durationUs, listensFor })`: a `wake` within
  `windowUs` of a labelled `keyword` event with the same `attrs.phrase`, or naming no phrase, is a
  hit, once per label. With `listensFor`, labels of other phrases leave `spoken`, and an unmatched
  `wake` inside one counts in `otherPhraseWakes`; any other `wake` is a false accept. It returns
  `spoken`, `hits`, `falseAccepts`, `otherPhraseWakes`, `hours` and `falseAcceptsPerHour`, so a
  caller can bound a rate that came out as zero.
- `scoreClip`'s clip-level `endpoint` outcome reads the pipeline's own classifier: the last `note`
  with a boolean `attrs.complete` (`classifierDecisions` lists them). An `endpoint` event is no
  decision, since a fallback timer or the appended tail silence closes every clip; a clip with no
  decision is predicted incomplete.
- `scoreClip` adds `transcript`, `vad` and `keyword` when their events and labels are there.
  `vadThreshold` defaults to 0.5 and `keywordWindowUs` to 1.5 s. Setting `keywordWindowUs` scores
  `keyword` on every clip, so a clip with no wake still counts its hours; `keywordPhrases` passes
  the pipeline's phrases to `keywordScore` as `listensFor`.

## Acoustic loopback scoring

A loopback rig plays a reply through a speaker while a second clip plays as the simulated user,
and records both with an independent microphone, the witness. Every acoustic event is located
on the witness's sample count W, so latencies never cross clocks.

- `alignLag(reference, recording, { maxLagSamples, from?, to? })` finds a known signal (a chirp,
  a reply, a user clip) in a recording by FFT cross-correlation. `lag` is fractional, refined by a
  parabola through the peak: `recording[n + lag]` best matches `reference[n]`. `peak` is the
  normalised correlation there. `secondPeakRatio` is the highest correlation outside the main lobe
  over the peak; near 1 means a repeated or periodic signal made the alignment ambiguous.
  Recording samples outside `[from, to)` count as silence.
- `clockMap(pairs, { sampleRate })` fits W against host time by least squares, from pairs of a
  host `bigint` nanosecond time and the W sample where the same event is heard. `toW` maps any
  host time; `driftPpm` is how much faster W runs than `sampleRate`; `residualUs` is the RMS fit
  error. Two pairs fix offset and drift; more pairs measure the scatter.
- `echoScore({ raw?, processed, sampleRate, replyOnlySpans, warmupUs, windowUs?, vad? })` tiles
  the reply-only spans with whole windows (500 ms by default) and gives, per window, ERLE in dB
  (sample-paired `raw` power over `processed` power; no `raw`, no ERLE) and the processed level
  in dBFS RMS, plus the share of VAD frames at or above `vad.threshold`. Windows and frames that
  start before `warmupUs` land in `warmup`, the rest in `main`.
- `bargeInScore(takes, { duckWindowUs, stopWindowUs, preOnsetUs })` scores takes of kind
  `interruption`, `stop-word`, `backchannel` and `reply-only`, each with a reply span, a user
  onset and the W instants of ducks and stops, all in microseconds. A duck or stop answers the
  onset when it falls from `preOnsetUs` before it to the window after it; latency is signed
  milliseconds from onset, through `latencyStats`. A stop earlier than that pre-empts the take:
  it counts as a false stop and leaves the missed counts and latencies. A stop-word take is
  answered by its stop alone. Backchannels are sorted into stopped, ducked and ignored. False
  ducks and stops are counted over reply audio no onset window covers, per minute.

Missed counts carry a Wilson 95% interval. False ducks and stops carry an exact one-sided 95%
Poisson upper bound, so none in 20 minutes reads as at most about 9 per hour, never a bare zero.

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
- It sets no pass thresholds and writes no report; a product reads the scores.

## Gotchas

- `mixAtSnr` measures both powers only over `speechBounds` of the speech, so silent padding does
  not bias the SNR. It throws on silent speech or silent noise rather than returning a mix at an
  undefined SNR.
- The clipping guard scales the whole mix, speech and noise together, to a 0.99 peak and returns
  the factor as `scale`; the SNR is unchanged, the absolute level is not.
- `concatWithGaps` labels each part's whole buffer. Trim a part with `speechBounds` first if it
  carries leading or trailing silence of its own.
- A ratio with nothing to divide by (`recall` with no complete turns, `earlyCloseRate` with no
  pauses, a percentile of no values) is `undefined`, not 0 or 1.
- Latency assumes the pipeline shares the harness's clock. An out-of-process pipeline whose
  monotonic clock has another base should report latency relative to the frame it received.
- Real-time pacing on a loaded machine runs late; read the `lateness_ns` of the frame events
  before trusting a latency figure.
- `verifyClip` returns `{ ok: false, reason }` for a missing, short or corrupt blob; it throws
  only on an unexpected file system error.

## Where it came from

New. The corpus and replay-harness work needed it, and nothing in the catalog covered manifest
schemas, a content-addressed file store or SNR mixing.
