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
| `scripts.json` | 20 plain and 20 technical utterances, 20 turn scripts of 2 to 4 phrases, and the keyword block: wake phrases, 10 carriers, 10 near misses |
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
| `gen-keyword` | each carrier once per wake phrase and once bare, then each near miss, in every `gen-keyword` voice; each clip also under every noise bed at the keyword SNR |

`gen-keyword` speaks the wake phrase and the carrier separately and joins them with `gapMs` of silence,
so the phrase's `keyword` event (`t_us` its first sample, `attrs.phrase` the exact phrase,
`attrs.t1_us` its last) comes from sample counts. Carriers with or without a phrase are
`addressed: true`; near misses are `addressed: false` with no event.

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

## Bench

Rule files in `bench/` hold what the owner tunes: model pins, pipeline parameter rows and the names
of the results-table measurements.

| Rule file | Holds |
| --- | --- |
| `models.json` | one row per model: URL (with how it was confirmed), sha256, bytes, licence as read, hosts, and either a file name or an archive's top directory; `diskFloorGiB` (default 20) |
| `pipelines.json` | named parameter rows: the pipeline, a free-form label (phrase gate, threshold, "always listening") and the parameters it reads; optional scoring settings (`vadThreshold`, `keywordWindowUs`) |
| `table.json` | measurement names, matched to a run by pipeline, set and (when given) params row |

```sh
titan-perception bench models fetch --id smart-turn-v3.2-cpu
titan-perception replay run --set gen-turns --pipeline energy-endpointer --params energy-700 --sample-resources --out runs/e1
titan-perception bench table --runs runs/e1 runs/k1 --out results.md
```

- **models fetch** puts the model in `$PERCEPTION_MODEL_DIR` (else the per-user cache, `models/`).
  A present copy whose sha256 matches the pin is kept without a download. The fetch is refused,
  before any network call, when free space after it would drop under the floor. Archives stream
  through `tar` and are never kept; a marker inside the unpacked directory records the archive's
  hash. A download whose sha256 is not the pin is deleted.
- **replay run --params** reads a `pipelines.json` row written for the same pipeline, and the report
  names it. `--sample-resources` adds `note` events: the pipeline's cold load (`load_ms`), and every
  500 ms this process's CPU % and RSS, plus sidecars' through `ps` (whose %cpu is a lifetime average
  on Linux). Every run, and `replay score --out`, writes `clips.txt` (one clip id per line) beside
  `report.json`.
- The report gains columns only for the scores a run produced: first-partial and final latency,
  VAD recall and false-speech rate, false onsets per hour (a clip with no `turns` label, such as a
  noise bed, counts as all non-speech), keyword hits and false accepts per hour with a 95% upper
  bound, CPU, RSS and cold load. A run with wakes, keyword labels or a `keywordWindowUs` scores
  keywords on every clip, so clips with no wake still count their hours.
- **bench table** writes one row per run, set and origin, so generated and human clips are never
  pooled. Each row names its clips file, the git sha, the manifest sha256, the machine class and
  the host role from `$PERCEPTION_HOST_ROLE` (`mac` or `server`; never the hostname).

### STT pipelines

Both read their model paths from `bench/models.json` under `$PERCEPTION_MODEL_DIR`, and their
terms from `corpus/spec/terms.json`. Every row that segments uses the same Silero v6.3 segmenter
row (the ported segmenter's defaults), so finalisation latencies compare across engines; a test
holds the rows to that.

| Pipeline | Rows | What it does |
| --- | --- | --- |
| `sherpa-stt` | `sherpa-560`, `sherpa-160`, `sherpa-560-hotwords`, `sherpa-560-segmenter` | Nemotron streaming transducer over `sherpa-onnx-node`, fed every 20 ms frame in a worker thread so decoding never delays frame pacing. A `partial` on each text change; a `final` on sherpa's endpoint rule, or (row `-segmenter`) on each Silero segment close, and at clip end. Hotwords are the terms' aliases, under modified beam search, with a BPE vocabulary derived from the archive's tokens. |
| `whisper-server` | `whisper-server-small`, `whisper-server-small-prompt`, `whisper-cli-small` | Silero segments, each sent as WAV to one warm `whisper-server` child per run (`/inference`), or to a `whisper-cli` process per segment (the cold path). A `final` per segment; the prompt row sends the terms list as Whisper's initial prompt. The server's CPU comes from `ps`, a lifetime average on Linux. |

whisper.cpp is built from source, not fetched: clone tag `v1.9.6` into the model directory as
`whisper.cpp-v1.9.6`, then build it with CMake (`cmake -B build-cpu -DCMAKE_BUILD_TYPE=Release`,
then `cmake --build build-cpu --target whisper-server whisper-cli`). The rows name that `bin`
directory. The real-model smoke lives in one file:

```sh
PERCEPTION_MODEL_DIR=<model dir> TITAN_TEST_HOST_STATE=1 pnpm vitest run products/perception/src/replay/pipelines/stt.smoke
```

## Imports

Public datasets and pulled clips come in through `corpus import`. `corpus/spec/public.json` names
each source: what to pick, the pinned revision or archive size, and its licence as read (where and
on what day). `corpus/LICENSES.md` holds the attributions and says which sets are local testing
only. Each import writes its rows into the manifest (sorted by id), then prints a PASS or FAIL line
for every set it wrote.

```sh
titan-perception corpus import librispeech   # ls-read (test-clean) and ls-others (dev-clean, addressed: false)
titan-perception corpus import smart-turn    # st-eot: clip-level endpoint labels only, no transcript
titan-perception corpus import librispeech-whole  # ls-dev-full: every dev-clean utterance, addressed: false
titan-perception corpus import ami           # ami-meet (whole headset mixes) and ami-turns (turn windows)
titan-perception corpus import esc10         # noise-esc10: 30 s chainsaw, helicopter and rain beds
titan-perception corpus import demand        # noise-demand: refuses while public.json marks it blocked
titan-perception corpus import pulled --url <url> --start 1:05 --end 1:35 --name <name> [--set video-pulled] [--kind av|audio]
```

| Set | Source | Labels |
| --- | --- | --- |
| `ls-read` | LibriSpeech test-clean, 60 utterances | transcript, speaker |
| `ls-others` | LibriSpeech dev-clean, 150 utterances | transcript, speaker, `addressed: false` |
| `ls-dev-full` | LibriSpeech dev-clean, all 2,703 utterances | transcript, speaker, `addressed: false` |
| `st-eot` | Smart Turn v3.1 test set, English human rows, 100 per endpoint value | `endpoint` |
| `ami-meet` | AMI headset mixes of the meetings public.json names, whole | `addressed: false` |
| `ami-turns` | the same mixes cut into windows of at most 60 s | turns from word timings, `addressed: false` |
| `noise-esc10` | ESC-10, six clips per class joined | noise class, `addressed: false` |
| `noise-demand` | DEMAND 16 kHz, one channel per environment | noise class, `addressed: false` |

- Downloads go to `<root>/raw/`. The two LibriSpeech archives are kept for re-imports; every other
  download is deleted once cut. Requests carry a generic user agent and nothing else.
- An import refuses to start when the corpus disk has less than `diskFloorGB` free.
- **Smart Turn** rows are picked through the Hugging Face datasets-server `filter` endpoint. The
  server serves only the dataset head, so the import stops if an asset URL names a revision other
  than the pinned one. Fallback, not built: download the parquet shards of the pinned revision and
  read the `audio`, `language`, `synthetic` and `endpoint_bool` columns with a parquet reader.
- **Pulled** clips need `yt-dlp`, which is not installed; installing it is an owner step, and the
  command exits with a message saying so. A pulled row has `source.local: true` and empty labels,
  written by hand from the cut.
- `corpus verify --set` (and `push`, `fetch`) take a generated set or any set the manifest holds;
  `corpus build` takes only generated sets.
- **AMI** turn labels are a heuristic over the manual word annotations: words from every channel
  join into spans wherever the silence between them is under `minGapMs` (300 ms). A span ends in
  `pause` when the same speaker opens the next span, else `complete`. A quick handover or overlap
  stays inside one span, since no silence there gives a detector anything to decide. Windows hold
  whole spans, open `leadMs` before the first word and close before the next span or `maxTailMs`
  after the last word, whichever comes first. Score `ami-turns` beside `st-eot`, never pooled.
