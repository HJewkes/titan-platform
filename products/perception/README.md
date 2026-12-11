# @titan-design/perception

The perception test corpus and, later, its replay bench. Private product; the CLI is
`titan-perception`.

## Corpus

Rule files in `corpus/spec/` say what the corpus holds; `corpus/manifest.json` lists every clip by
sha256 with its labels. Git holds those two and the code. Clip bytes live outside git, under
`<root>/blobs/sha256/<ab>/<sha256>.<ext>`, where the root is `$PERCEPTION_CORPUS_DIR` or else the
per-user cache (`appDirs("perception").cache` + `/corpus`).

| Rule file | Holds |
| --- | --- |
| `scripts.json` | 20 plain and 20 technical utterances, and 20 turn scripts of 2 to 4 phrases |
| `terms.json` | each technical term: written form, spoken reading (a `[word](/misaki phonemes/)` override is allowed), recogniser aliases |
| `voices.json` | voices, the engine that speaks each, and which sets each voices |
| `pauses.json` | mid-turn gaps, lead-in and trailing silence |
| `noise.json` | SNR grid, mixing seed, generated noise beds and quiet clips |
| `video.json` | box-motion scenes and their move windows |

Generated sets (`core` is all of them):

| Set | Clips |
| --- | --- |
| `gen-tech` | every utterance in every `gen-tech` voice |
| `gen-turns` | every turn script in every `gen-turns` voice, gaps labelled from sample counts |
| `gen-noise` | the noise beds, then every technical utterance in the mix voice under each bed at each SNR |
| `gen-quiet` | long clips with no speech, labelled `addressed: false` |
| `gen-video` | ffmpeg `lavfi` scenes labelled with `motion_start` and `settle` events |

## Commands

```sh
titan-perception corpus build --set core      # generate, store, update the manifest
titan-perception corpus verify                # PASS or FAIL per set
titan-perception corpus push --remote <host:path>
titan-perception corpus fetch --remote <host:path>
```

- **build** reports one line per clip. `reproduced`: same bytes. `drifted`: same recipe and
  parameters, different bytes (Kokoro is not promised bit-exact across onnxruntime versions); the
  manifest keeps its row unless `--update` is passed. `changed`: the spec changed the clip.
  `skipped`: this host cannot make it (the `say` voice off macOS); the manifest row is kept.
- **Kokoro** runs with `unknownWords: "fail"`, so a word the G2P cannot read stops the build with
  the word named. Give the term a reading in `terms.json`.
- **push** and **fetch** run rsync over ssh with a list of blob paths. The remote comes from
  `--remote` or `$PERCEPTION_CORPUS_REMOTE`. `fetch` refuses when free space would drop under
  10 GiB.

## Replay

`replay` feeds corpus clips to a pipeline in 20 ms frames, logs `process.hrtime.bigint()` for every
frame handed over and every pipeline event, and scores the log against the manifest labels.

```sh
titan-perception replay run --set gen-turns --pipeline energy-endpointer [--realtime] [--out <dir>]
titan-perception replay stream --clip gen-turns/u01/af_heart [--log frames.jsonl] > clip.pcm
titan-perception replay score --log frames.jsonl --log pipeline.jsonl [--out <dir>]
```

- **run** replays every clip of the sets (`--limit n` takes the first n) through a fresh pipeline
  instance each and writes `events.jsonl`, `report.json` and `report.md` to `--out` (default: the
  per-user cache, `runs/`). Without `--realtime` frames go out as fast as the pipeline takes them.
- **stream** writes one clip as int16 little-endian mono 16 kHz PCM to stdout, paced at real time,
  then the 1.5 s tail silence. `--log` records when each frame went out, for an out-of-process
  pipeline to be scored against.
- **score** reads logs from any process. Each clip's events follow a `note` event whose
  `attrs.clip` is the clip id; several logs for one clip are merged by host time.
  `process.hrtime.bigint()` shares its base across processes on Linux and macOS (the
  `hrtime.test.ts` check), so a pipeline stamps events with its own clock.

Reference pipelines, which exist to prove the harness: `energy-endpointer` (a frame at or above
-40 dBFS RMS is speech; 700 ms of quiet after speech emits `endpoint`; deterministic) and
`batch-whisper` (the same endpointer, then `speech-stt` `whisperStt` on each closed segment, emitted
as a `final` with its text; `--model-cache <dir>` points at the weights).

The report has one row per set, and generated and human sets are never pooled into one figure:
WER and term recall (pooled over the set, only when the pipeline emitted text), end-of-turn recall,
early closes on labelled pauses, signed endpoint latency p10/p50/p90 in ms (endpoint host time minus
that of the frame carrying the turn end), wakes per hour and frame lateness p99. It also records the
machine class (no hostname), the git sha and the manifest's sha256. A run whose frame lateness p99
is over 5 ms is flagged **not real-time**: its latencies measured the machine, not the pipeline.

Video clips are decoded by an ffmpeg child to 320x180 grey frames with `t_us` from each frame's PTS
(`src/replay/frame-source.ts`). It is product-side and small on purpose until a low-tier raw-frame
iterator exists.
