# @titan-design/perception

## 0.1.0

### Minor Changes

- 4627aca: Add the `apple-batch` replay pipeline (Apple SpeechTranscriber through `dc-apple-transcribe`, one process per Silero v6.3 segment, macOS only) and the `moonshine` pipeline (Moonshine small streaming through `@moonshine-ai/moonshine-wasm`, decoded in a worker thread, latency only), with their bench rows and pins for the Moonshine small streaming model files.
- 5771205: Add `bench models fetch` (sha256-pinned, disk-floored model downloads), `bench table`, `replay run --params` and `--sample-resources`, a `clips.txt` beside every report, and report columns for transcript latency, VAD, keyword and resource scores.
- 9213ec2: Add `bench tts --engine <kokoro|sherpa-kokoro|pocket>`: replies from `bench/replies.json` fed at 50 tokens per second, split into sentences as they close, and timed to first audio, with underruns, RTF and cold load per engine. `bench/models.json` gains pinned sherpa Kokoro v1.1 and Pocket TTS rows.
- 7e448eb: New product `perception` (bin `titan-perception`). `corpus build --set core` generates the speech, turn, noise, quiet and box-motion video clips from the rule files in `corpus/spec/`, stores them by sha256 and reports each rebuilt clip as reproduced, drifted, changed, skipped or removed. `corpus verify`, `corpus push` and `corpus fetch` check the blobs and sync them over ssh.
- 3f4678e: Add the `gen-keyword` set, `corpus import librispeech-whole` (`ls-dev-full`) and `corpus import ami` (`ami-meet`, `ami-turns`); `corpus verify`, `push` and `fetch` now accept any set the manifest holds.
- cdd69e1: Add the keyword and speaker benches: `kws`, `text-keyword` and `always-listening` replay pipelines with their params rows, `bench/keywords.json`, and `bench speaker` over `bench/speaker.json` (rejection of other voices at 95% held-out acceptance, plus EER).
- 849fb2f: Add `corpus import` for LibriSpeech, the Smart Turn test set, ESC-10 and DEMAND noise beds and pulled clips, with a licence ledger in `corpus/LICENSES.md`.
- 2a99dd0: Add bench rows silero-v6.3-tuned, whisper-server-small-prompt-nofallback (new `temperatureInc` param) and always-listening speaker gates calibrated on held-out clips of the enrolled voice; `replay run` leaves out clips a pipeline enrols or calibrates on. `table.json` rows take a `dropped` reason, and sherpa-kokoro is marked dropped.
- 612ee7f: Score VAD false onsets and recall over the segments the row's own segmenter keeps, replayed over the logged chunk probabilities; the per-frame figures stay as separately named columns. Replace the bench row silero-v6.3-tuned (a per-frame 0.99 threshold) with silero-v6.3-min400 (0.9/0.6, 400 ms minimum speech).
- 6dfde10: Add `replay run`, `replay stream` and `replay score`, the energy-endpointer and batch-whisper reference pipelines, and the per-set replay report.
- ea0e188: Add the `rig` command group with `rig aec3-offline --take <dir>`, which re-runs WebRTC AEC3 (`@ennuicastr/webrtcaec3.js` 0.3.0, WASM, BSD-3-Clause) over a stored take's mic and reference and writes the cleaned stream beside them. The AEC3 adapter rebuffers any chunk size to 10 ms periods, analyses render before processing capture for each period, caps how far render runs ahead, and reports underflows and ms per frame.
- 5bfc778: Add the `rig-replies` and `owner-sim` corpus sets for the loopback rig, stored at 24 kHz through a per-set `sampleRates` field in `voices.json` (16 kHz stays the default). Owner clips carry their kind and speech onset and end; replay refuses clips that are not 16 kHz. `rig/takes.json` now draws replies and owner clips from these sets.
- 0ccf685: Add `rig run`, which drives the native audio probe over its framed pipe protocol, plays replies with a simulated owner clip at seeded onsets, feeds the mic (or AEC3's output) to an injected barge-in detector, and stores each take's reference, mic, witness, log and stream indices under `$PERCEPTION_PRIVATE_DIR`. The run refuses a private root inside a git work tree or under a folder matched by `$PERCEPTION_REFUSED_FOLDERS` (comma-separated regular expressions), a run over the disk cap, battery power, or a default output other than the named speakers. Rule files `rig/takes.json`, `rig/volumes.json` and `rig/storage.json` hold the take list, volumes and storage limits.
- 5611501: Add the rig's barge-in detector (Silero plus the stop-word spotter, with VAD rows in `rig/bargein.json`), wire it into `rig run`, and add `rig score`, which turns a run's takes into barge-in latency, misses, false barge-ins, residual echo and near-end level, as numbers and take ids only.
- ec46bc1: Add `replay run --tail-ms` and a params row's `run.tailSilenceUs` (4 s for `smart-turn-200`, past its 3.0 s fallback); run every whisper row, `text-keyword` included, through one `whisper-cli` helper on the pinned whisper.cpp v1.9.6 build; end resource sampling normally when a sidecar has already exited; run each real-model smoke file in its own process so they can run together.
- e222c1d: Ready the scorer and `bench table` for the PX-11 server runs. Reports gain an end-of-turn classifier score for clip-level `endpoint` labels (accuracy with n and a Wilson 95% interval, precision, recall), keyword recall per wake phrase, and false accepts on clips with no phrase spoken, with hours and the rule-of-three bound. TTS rows get their own columns (first audio p50/p90, RTF, underruns, failures out of n) on one `replies` row per engine. `bench speaker` reports a speaker with no impostor clip as "not measured" in place of NaN, and `--out` writes a report `bench table` reads. `bench/table.json` names a row for every pipeline on main.
- ae905d6: Add the `sherpa-stt` (streaming Nemotron over `sherpa-onnx-node`, decoded in a worker thread) and `whisper-server` (whisper.cpp server or per-segment CLI behind the Silero v6.3 segmenter) replay pipelines, their bench rows, and pins for the Nemotron 560 ms and 160 ms, Silero v6.3 and small.en models.
- 2983425: Add the `silero`, `silence-timer` and `smart-turn` replay pipelines, their params rows, and model rows for Silero v4 and v6.3.
- c8fd82e: rig run takes `--vad` and records the detector's VAD row in every take; rig run schedules owner-only takes; rig score reads the VAD row from the takes, and with `--bypass` reports near-end attenuation against the none run and VP ERLE from the witness scaled by the bypass gain, in its own labelled row.

### Patch Changes

- fc72c3c: Fail instead of hanging when a child dies or goes silent: `sherpa-stt` and `moonshine` flushes reject once the decoder worker exits, a Smart Turn prediction times out after 30 s, and `rig run` fails a take whose probe exits or stalls, stopping its witness and owner players and restoring the volume. `rig capture-cost` errors now carry stderr written after the child's exit.
- ef5f800: Reserve the noisy mixes of a speaker gate's enrolment clips (`<enrol id>/…`) from scoring, as well as the enrolment clips themselves, so the calibrated always-listening rows are not scored on enrolment speech.
- 9b7b677: Add the `probe-bypass`, `probe-vp` and `aec3` routes to `rig capture-cost`: CPU and RSS of Node plus the probe, mic callback cadence (frames per callback, arrival and `mHostTime` intervals), dropped samples from index gaps, AEC3 ms per 10 ms frame, and the clock behind `mHostTime` from the run's own clock pairs. The `ffmpeg-cam` route now runs `audio-probe clocks` beside ffmpeg when `--probe` is given (`--clocks` still overrides), and every route records `pmset -g therm` before and after. `--device` is needed only by the sox and ffmpeg routes.
- f97525e: Add `rig capture-cost` for the `sox-mic` and `ffmpeg-cam` routes: CPU and RSS of Node plus the capture child, chunk or frame cadence, dropped camera frames, first data after spawn, and the clock behind ffmpeg's `pts_time` when probe clock pairs are given. Frames are counted, never stored. The probe and AEC3 routes are refused as not built yet.
- 55768da: Run the `smart-turn` pipeline's model in its own process, so a prediction no longer delays the audio frames behind it in a real-time run. A stale answer, one that arrives after speech resumed, is noted as `discarded` and never closes the turn; each note now also carries `handover_ms`, the round trip beyond the model's own `inference_ms`.
- Updated dependencies [8a69e02]
- Updated dependencies [2bda4c5]
- Updated dependencies [7a620f7]
- Updated dependencies [a3ceac0]
- Updated dependencies [612ee7f]
- Updated dependencies [35b1f0b]
- Updated dependencies [305eb67]
- Updated dependencies [533d2ad]
- Updated dependencies [4d92774]
- Updated dependencies [2983425]
- Updated dependencies [8d4a666]
- Updated dependencies [612ee7f]
- Updated dependencies [9d4803e]
- Updated dependencies [c778843]
- Updated dependencies [e5d8d29]
- Updated dependencies [3d19ff3]
- Updated dependencies [7216d2c]
- Updated dependencies [f238505]
- Updated dependencies [bb34b62]
- Updated dependencies [6f19411]
  - @titan-design/app-paths@0.2.0
  - @titan-design/media-replay@0.1.0
  - @titan-design/speech-keyword@0.1.0
  - @titan-design/speech-stt@0.2.0
  - @titan-design/speech-vad@0.1.0
  - @titan-design/speech-vet@0.2.0
  - @titan-design/turn-detect@0.1.0
  - @titan-design/speech-tts@0.1.2
