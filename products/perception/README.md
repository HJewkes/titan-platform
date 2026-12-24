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
| `scripts.json` | 20 plain and 20 technical utterances, 20 turn scripts of 2 to 4 phrases, the keyword block: wake phrases, 10 carriers, 10 near misses, and the rig block: 14 replies and the owner's interruption, stop and backchannel lines |
| `terms.json` | each technical term: written form, spoken reading (a `[word](/misaki phonemes/)` override is allowed), recogniser aliases |
| `voices.json` | voices, the engine that speaks each, which sets each voices, and any set's own sample rate |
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

Rig sets, built by name and left out of `core` (`corpus build --set rig-replies owner-sim`):

| Set | Clips |
| --- | --- |
| `rig-replies` | each `scripts.json` `rig.replies` line spoken whole in the reply voice, about 20 s each |
| `owner-sim` | each `rig.owner` line (interruption, stop, backchannel) in both owner voices, none of them the reply voice; ids are `owner-sim/<kind>/<line>/<voice>` |

Both are stored at 24 kHz, Kokoro's own rate (`voices.json` `sampleRates`; a set not listed is
16 kHz), because the loopback rig resamples them to 48 kHz for an echo canceller that a 16 kHz clip
would leave untested above 8 kHz. Replay and the bench read 16 kHz only and refuse these clips by
name. An owner clip's event is named by its kind; its `t_us` and `attrs.t1_us` are the speech onset
and end from sample counts. A reply that says a stop or backchannel word fails the spec check.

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
titan-perception replay score --log frames.jsonl --log pipeline.jsonl [--out <dir>] [--pipeline <name> --params <row> --mode fast]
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
  `hrtime.test.ts` check), so a pipeline stamps events with its own clock. To re-score a log that
  `replay run` wrote, pass its `--pipeline`, `--params` row and `--mode`: the pipeline decides
  whether a missed turn end is a 0% recall or no endpointer at all, and whether the clip-level
  end-of-turn classifier figure applies (only a pipeline that logs its own complete/incomplete
  decisions has one); the row gives the keyword phrases and window.

Reference pipelines, which exist to prove the harness: `energy-endpointer` (a frame at or above
-40 dBFS RMS is speech; 700 ms of quiet after speech emits `endpoint`; deterministic) and
`batch-whisper` (the same endpointer, then `speech-stt` `whisperStt` on each closed segment, emitted
as a `final` with its text; `--model-cache <dir>` points at the weights).

The report has one row per set, and generated and human sets are never pooled into one figure:
WER and term recall (pooled over the set, only when the pipeline emitted text), end-of-turn recall,
early closes on labelled pauses, signed endpoint latency p10/p50/p90 in ms (endpoint host time minus
that of the frame carrying the turn end), wakes per hour and frame lateness p99. It also records the
machine class (no hostname), the git sha and the manifest's sha256. A run whose frame lateness p99
is over 5 ms is flagged **not real-time**: its latencies measured the machine, not the pipeline. A
fast run prints no endpoint latency: without pacing, an endpoint's host time minus its frame's is
compute time per decision.

Video clips are decoded by an ffmpeg child to 320x180 grey frames with `t_us` from each frame's PTS
(`src/replay/frame-source.ts`). It is product-side and small on purpose until a low-tier raw-frame
iterator exists.

## Bench

Rule files in `bench/` hold what the owner tunes: model pins, pipeline parameter rows and the names
of the results-table measurements.

| Rule file | Holds |
| --- | --- |
| `models.json` | one row per model: URL (with how it was confirmed), sha256, bytes, licence as read, hosts, and either a file name or an archive's top directory; `diskFloorGiB` (default 20) |
| `pipelines.json` | named parameter rows: the pipeline, a free-form label (phrase gate, threshold, "always listening") and the parameters it reads; optional scoring settings (`vadThreshold`, `keywordWindowUs`) and run settings (`run.tailSilenceUs`) |
| `table.json` | measurement names from the plan's section 7, matched to a run by pipeline, set and (when given) params row; a run row takes every row that matches |
| `keywords.json` | wake phrase lists: one row per phrase and one for all four; list order is the text match's order |
| `speaker.json` | speaker check rows: model, enrolment sets and speakers, enrolment size, impostor sets, acceptance, clip cap per speaker |
| `replies.json` | `bench tts` input: 20 synthetic replies, the token rate (50 per second), the warm-up count (3), and the spoken reading of each code identifier, written as `corpus/spec/terms.json` writes them |

```sh
titan-perception bench models fetch --id smart-turn-v3.2-cpu
titan-perception replay run --set gen-turns --pipeline energy-endpointer --params energy-700 --sample-resources --out runs/e1
titan-perception bench tts --engine sherpa-kokoro --threads 4 --out runs/t-sherpa
titan-perception bench table --runs runs/e1 runs/k1 --out results.md
```

- **models fetch** puts the model in `$PERCEPTION_MODEL_DIR` (else the per-user cache, `models/`).
  A present copy whose sha256 matches the pin is kept without a download. The fetch is refused,
  before any network call, when free space after it would drop under the floor. Archives stream
  through `tar` and are never kept; a marker inside the unpacked directory records the archive's
  hash. A download whose sha256 is not the pin is deleted.
- **replay run --params** reads a `pipelines.json` row written for the same pipeline, and the report
  names it. Each clip is followed by 1.5 s of silence unless the row's `run.tailSilenceUs` asks for
  more, as `smart-turn-200` does (4 s, past its 3.0 s fallback); `--tail-ms` overrides both. `--sample-resources` adds `note` events: the pipeline's cold load (`load_ms`), and every
  500 ms this process's CPU % and RSS, plus sidecars' through `ps` (whose %cpu is a lifetime average
  on Linux). Every run, and `replay score --out`, writes `clips.txt` (one clip id per line) beside
  `report.json`.
- The report gains columns only for the scores a run produced: first-partial and final latency,
  end-of-turn classifier accuracy over clip-level `endpoint` labels (st-eot: n, a Wilson 95%
  interval, precision and recall), segment false onsets per hour (kept segments that start outside every turn) and segment recall (turns a kept segment overlaps), per-frame VAD recall, false-speech rate and false onsets per hour (a noise
  bed, which has a `noise` label and no `turns`, counts as all non-speech; a speech clip with no
  `turns`, such as ls-read, is left out), keyword hits, recall per wake phrase, and false accepts
  with hours and the 95% upper bound, overall and on clips with no phrase spoken (never a bare 0),
  CPU, RSS and cold load. Per-phrase recall counts the phrases passed in `phrases` (the run's
  `keywords.json` row), else every phrase the clips label. A run with wakes, keyword labels or a `keywordWindowUs` scores
  keywords on every clip, so clips with no wake still count their hours.
- **Keyword pipelines.** `kws` runs the sherpa keyword spotter over every frame and emits a `wake`
  naming the phrase (params: a `keywords.json` row, `threshold`, `score`). `text-keyword` is the
  baseline listener's method as a comparison: Silero v4 segmenter, one `whisper-cli` tiny.en process per
  utterance from the pinned whisper.cpp build (see STT pipelines), then its whole-word text match
  (`whisperModel` is a file in the model directory). `always-listening` wakes on every Silero utterance with no phrase gate; with a
  `speaker` param it embeds each utterance and wakes only above the enrolment threshold, logging a
  rejected one as a `note`. The gate takes a fixed `threshold`, or a `calibrate` block that sets it at
  `acceptance` (default 95%) of the enrolled voice's labelled speech in the clips under `prefixes`;
  each decision logs `speaker_cos` and `speaker_threshold`. `replay run` leaves out every enrolment
  and calibration clip, so a calibrated row is never scored on what it learned from, and the same
  row run on `ls-dev-full` counts false accepts at the same threshold. Its enrolment and calibration
  clips are read from this product's manifest and `$PERCEPTION_CORPUS_DIR`. A keyword label's `t_us` is the phrase start, so each row sets
  `keywordWindowUs` to cover the phrase plus the pipeline's delay (2 s for `kws`, 15 s for the
  utterance-level pipelines).
- **bench speaker** enrols each speaker from the first N clips by id (default 5), holds the rest
  out, sets the threshold where held-out acceptance is 95% (never on enrolment clips) and reports
  the share of other speakers' clips rejected there, plus the equal error rate. Generated-only,
  human-only and cross rows are separate. AMI rows: not measured, set not built. A speaker with no
  impostor clip is reported "not measured (0 impostor clips)" and left out of the pooled figures.
  `--out` also writes `report.json` (pipeline `speaker`, one row per speaker rule row, set named
  after it) and `clips.txt`, for `bench table`.

```sh
titan-perception replay run --set gen-keyword --pipeline kws --params kws-hey-coach-t25
titan-perception replay run --set ls-dev-full --pipeline always-listening --params always-listening-v6
titan-perception bench speaker --row human-wespeaker --out runs/p1
```

- **bench table** writes one row per run, set and origin, so generated and human clips are never
  pooled. Each row names its clips file, the git sha, the manifest sha256, the machine class and
  the host role from `$PERCEPTION_HOST_ROLE` (`mac` or `server`; never the hostname). The results
  cell lists only the metrics the row has: a wake rate only for a run that woke, TTS and speaker
  rows only their own columns.
- **bench tts --engine <kokoro|sherpa-kokoro|pocket>** feeds each reply one word at a time at the
  rule file's rate, hands each sentence to the engine as its last word arrives, and speaks the
  sentences one after another. Per reply: first token to first audio available (the sherpa engines'
  first streamed chunk; `synthesize` resolving for speech-tts Kokoro), underruns at real-time
  playback from the first sentence being ready, and RTF; once per run, the cold load (engine load
  through a one-word sentence). Warm-up replies are spoken and dropped. A reply with a word the
  engine has no reading for fails and is named: misaki's G2P decides for speech-tts Kokoro,
  `lexicon-us-en.txt` for sherpa Kokoro (which otherwise skips the word silently); Pocket reads any
  text. `kokoro` runs on the speech runtime's device; the sherpa engines run on the CPU with
  `--threads`. The run directory gets `report.json` and `clips.txt` for `bench table` (one row
  per engine on set `replies`, with its own TTS columns: replies failed out of n, first audio
  p50/p90 ms, RTF p50/p90, underruns as count and total ms, plus CPU, RSS and cold load), and
  `tts.md` with T1 to T3 on one line.
- **sherpa-kokoro is dropped from the TTS candidate list.** It failed 10 of 20 bench replies with
  "cannot read" on plain inflected words (returns, deletes, handles, retries, explains, sentences,
  results, errors, awaited, vec). The engine code stays and `bench tts --engine sherpa-kokoro`
  still runs; `table.json` marks its T1 to T3 rows `dropped` with that reason, and `bench table`
  prints it beside the measurement.

### VAD and end-of-turn pipelines

Each takes its thresholds from a params row; none has code defaults. Silero sees 512-sample
chunks, rebuffered from the 20 ms harness frames by `src/replay/pipelines/rebuffer.ts`, and logs
each chunk's probability as a `vad` event with `attrs.p`. None of them closes a turn at the end of
the clip, so a turn still open when the tail silence runs out is a miss; `smart-turn-200` sets a 4 s
tail so its 3.0 s fallback can fire.

| Pipeline | Rows | Closes a turn when |
| --- | --- | --- |
| `silero` | `silero-v4-default` (the current listener), `silero-v6.3-default`, `silero-v6.3-min400` (0.9/0.6 with a 400 ms minimum speech, chosen on gen-noise). V1 and V2 replay the row's own segmenter (enter and exit thresholds, hangover, minimum speech) over the logged chunk probabilities, so a kept R1 log can be re-scored; the per-frame figures at the row's `vadThreshold` stay as separate columns | the ported segmenter's hangover, counted in 32 ms chunks, ends an utterance |
| `silence-timer` | `silence-500`, `silence-700`, `silence-1000` | the Silero v6.3 gate has been silent for the hangover, checked at every 20 ms frame |
| `smart-turn` | `smart-turn-200` | Smart Turn v3.2 says complete at a 200 ms stop, or 3.0 s of silence passes; each prediction is a `note` with `probability` and `inference_ms` |

```sh
titan-perception bench models fetch --id silero-vad-v6.3
titan-perception replay run --set gen-turns --pipeline smart-turn --params smart-turn-200 --realtime --out runs/st
```

Smart Turn runs in its own process (`src/replay/pipelines/smart-turn-process.ts`): feature
extraction and onnxruntime's `session.run` each hold their thread for about 30 ms, and
onnxruntime-node 1.21 aborts once a second thread of a process uses it, which Silero on the frame
thread already does. Its load counts as the run's cold load, and `--sample-resources` reads it as a
sidecar. With `--realtime`, a push never waits for a prediction: at most one is in flight, its
answer is applied at the first frame after it arrives, and an answer that arrives after speech
resumed, or after the fallback closed the turn, is noted with `discarded: true` and its verdict
under `discarded_complete`, so the scorer never reads it as the clip's decision. Fast mode applies
each answer at the frame that asked, as if inference were instant, so its log is reproducible.
Each `note` carries `inference_ms`, the model's own time in the child, and `handover_ms`, the rest
of the round trip.

### STT pipelines

They read their model paths from `bench/models.json` under `$PERCEPTION_MODEL_DIR`, and their
terms from `corpus/spec/terms.json`. Every row that segments uses the same Silero v6.3 segmenter
row (the ported segmenter's defaults), so finalisation latencies compare across engines; a test
holds the rows to that.

| Pipeline | Rows | What it does |
| --- | --- | --- |
| `sherpa-stt` | `sherpa-560`, `sherpa-160`, `sherpa-560-hotwords`, `sherpa-560-segmenter` | Nemotron streaming transducer over `sherpa-onnx-node`, fed every 20 ms frame in a worker thread so decoding never delays frame pacing. A `partial` on each text change; a `final` on sherpa's endpoint rule, or (row `-segmenter`) on each Silero segment close, and at clip end. Hotwords are the terms' aliases, under modified beam search, with a BPE vocabulary derived from the archive's tokens. |
| `whisper-server` | `whisper-server-small`, `whisper-server-small-prompt`, `whisper-server-small-prompt-nofallback`, `whisper-cli-small` | Silero segments, each sent as WAV to one warm `whisper-server` child per run (`/inference`), or to a `whisper-cli` process per segment (the cold path). A `final` per segment; the prompt row sends the terms list as Whisper's initial prompt. `temperatureInc` sets whisper.cpp's temperature fallback step (`temperature_inc`, or `--temperature-inc` for the CLI); 0 turns fallback off, which removes the prompt row's latency tail on short mid-phrase segments. The server's CPU comes from `ps`, a lifetime average on Linux. |
| `apple-batch` | `apple-batch` | macOS only; refused on any other platform before anything loads. Silero segments, each written to a scratch WAV and run through `dc-apple-transcribe transcribe en-US <wav>` (Apple SpeechTranscriber, batch, no contextual strings), one process per segment; its JSON words become one `final`. A non-zero exit, such as exit 3 when the OS speech assets are missing, becomes a `note` and no `final`. Check the assets first with `dc-apple-transcribe status en-US`, which prints `installed`. |
| `moonshine` | `moonshine-small` | Moonshine small streaming through `@moonshine-ai/moonshine-wasm` (WASM in Node), in a worker thread. It is in the table for latency only (S5 to S7). Moonshine closes lines with its own voice detector: each change to a line's text is a `partial`, and each completed line a `final`. It emits no `endpoint`. The model is seven files, each pinned in `bench/models.json` as `moonshine-small-streaming-en/<file>`; fetch each id. The WASM build runs several threads, so its CPU can go above 100%. |

Every whisper row (`whisper-server`, `whisper-cli-small` and both `text-keyword` rows) runs one
pinned whisper.cpp build, `WHISPER_CPP_BIN` in `src/replay/pipelines/whisper-cli.ts`; a row may
name another `bin` directory, none does. `bench models` neither fetches nor verifies it, because
it is built from source: clone tag `v1.9.6` into the model directory as `whisper.cpp-v1.9.6`, then
build it with CMake (`cmake -B build-cpu -DCMAKE_BUILD_TYPE=Release`, then
`cmake --build build-cpu --target whisper-server whisper-cli`), which leaves both programs in
`whisper.cpp-v1.9.6/build-cpu/bin`. Moving the pin means a new directory and a new constant.

The real-model smokes (`stt`, `keyword`, `vad-turn`, `tts`) run only on request. The root vitest
config gives each smoke file its own forked process, because onnxruntime-node aborts when a second
worker thread of one process runs a session, so they can run in one invocation:

```sh
PERCEPTION_MODEL_DIR=<model dir> PERCEPTION_CORPUS_DIR=<corpus root> TITAN_TEST_HOST_STATE=1 pnpm vitest run --project native-smoke
```

## Loopback rig

`rig run` plays replies through the native audio probe while a second clip plays as the simulated
owner, and records each take for scoring:

```sh
PERCEPTION_PRIVATE_DIR=<private dir> titan-perception rig run --condition none|aec3|vp --volume mid \
  --probe <probe binary> --mic "<witness mic>" --speakers "<output device>" [--takes smoke|edge|headline] \
  [--vad v4|v6.3]
```

- **Privacy.** Room audio is written only under `$PERCEPTION_PRIVATE_DIR` (default
  `<per-user data>/perception/private`). The run refuses to start when that root sits inside a
  git work tree or under a folder matched by `rig/storage.json` (empty as shipped) or by the
  comma-separated regular expressions in `$PERCEPTION_REFUSED_FOLDERS`, when the run would exceed the
  disk cap or floor there, when the Mac is on battery, or when the default output is not the
  `--speakers` device. The device names in `rig/volumes.json` are placeholders.
- **The probe** is a small native program built outside this repository; pass its path with
  `--probe`. Conditions `none` and `aec3` run it with voice processing bypassed (`aec3` cleans the
  raw mic in process with WebRTC AEC3); `vp` runs it with voice processing on.
- **Take list.** `rig/takes.json` and its seed fix the take list, which is written to the run
  directory as `takes.json` before anything plays. Each take is a start chirp, the reply (with the
  owner clip started at a seeded onset), and an end chirp. An `ownerOnly` take plays silence in the
  reply's place (1 s, the owner clip, 1 s), so the owner's level can be read with no echo under it.
  The condition never changes the draw: runs that share a row and seed play the same replies, so the
  `none` run at a volume is the bypass twin of the `aec3` and `vp` runs at that volume.
- **Stored per take**, in `<private dir>/rig/<run>/<take>/`: `ref.wav` (what the speaker was
  handed, chirps included), `mic.wav` (the probe's capture: raw in `none` and `aec3`, processed in
  `vp`), `aec3.wav` (in `aec3`, on the capture counter, not trimmed for AEC3's own delay),
  `witness.wav` (an independent sox recording, the scoring clock), `log.jsonl` (every frame header,
  event, command and detector decision) and `take.json` (each stream's first sample index, and why
  the take is void if it is).
- **Detector.** `rig run` listens with the barge-in detector in `src/rig/barge.ts`: Silero on the
  mic (or AEC3's output) resampled to 16 kHz, plus the keyword spotter for "stop" and "wait". Its
  timings, keyword list and VAD rows live in `rig/bargein.json`; `v4` is the default row, and
  `--vad v6.3` picks another for a run. The row is written into `takes.json` and every take's
  `take.json`. Models load on the first take, from the bench model folder
  (`bench models fetch --id silero-vad-v4`, and the keyword model).

`rig score` turns a run directory into numbers: per take it finds both chirps, the reply and the
owner clip in the witness, then reports missed and false ducks and stops, duck and stop latency
(owner speech onset to the reply going quiet, both on the witness clock), the detection and
actuation split, residual echo (ERLE where AEC3 output sits beside the raw mic, residual level, and
the speech-like share under the VAD row the takes recorded) and the owner's level in each stream.
The report holds numbers and take ids only:

```sh
titan-perception rig score --run <private dir>/rig/<run> --out <results dir> \
  [--bypass <private dir>/rig/<none run at the same volume>] [--vad none]
```

- **VAD row.** Read from the takes. `--vad` may repeat it or say `none` to skip the speech-like
  share; any other row is refused.
- **Bypass run.** `--bypass` names the `none` run at the same volume (a `none` run is its own). It
  gives two figures. **Near-end attenuation**: the owner-only takes' owner level in the bypass mic,
  minus the owner's level in this run's double-talk takes, per stream (positive is quieter).
  **VP ERLE**: per reply, the bypass take gives the witness-to-mic gain and the render-to-mic delay;
  the `vp` take's witness, scaled and shifted by those, stands in for its raw echo. That figure is
  level-based and approximate (VP's gain control moves it), so it has its own row, labelled
  `witness x bypass gain`, never the sample-paired AEC3 ERLE row.

**Probe protocol (as the client speaks it).** Frames in both directions are a u32 little-endian
length (type byte plus body), one ASCII type byte, then the body. Down: `P` play (`{id}` + PCM),
`G` gain (`{db, rampMs}`), `S` stop (`{rampMs}`), `C` chirp (`{amp}`), `Q` quit, `K` ping. Up: `c`
capture and `r` render (header + PCM), `k` clock pair, `e` event. Audio bodies are a JSON line,
optional space padding, a newline, then 48 kHz mono float32 PCM. Sample indices count per stream
from unit start, and a gap means dropped records. Host times are nanosecond decimal strings on the
absolute host clock; each clock frame pairs it with the continuous clock, which is Node's hrtime
base.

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
