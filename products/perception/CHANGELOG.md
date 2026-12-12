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
- ec46bc1: Add `replay run --tail-ms` and a params row's `run.tailSilenceUs` (4 s for `smart-turn-200`, past its 3.0 s fallback); run every whisper row, `text-keyword` included, through one `whisper-cli` helper on the pinned whisper.cpp v1.9.6 build; end resource sampling normally when a sidecar has already exited; run each real-model smoke file in its own process so they can run together.
- e222c1d: Ready the scorer and `bench table` for the PX-11 server runs. Reports gain an end-of-turn classifier score for clip-level `endpoint` labels (accuracy with n and a Wilson 95% interval, precision, recall), keyword recall per wake phrase, and false accepts on clips with no phrase spoken, with hours and the rule-of-three bound. TTS rows get their own columns (first audio p50/p90, RTF, underruns, failures out of n) on one `replies` row per engine. `bench speaker` reports a speaker with no impostor clip as "not measured" in place of NaN, and `--out` writes a report `bench table` reads. `bench/table.json` names a row for every pipeline on main.
- ae905d6: Add the `sherpa-stt` (streaming Nemotron over `sherpa-onnx-node`, decoded in a worker thread) and `whisper-server` (whisper.cpp server or per-segment CLI behind the Silero v6.3 segmenter) replay pipelines, their bench rows, and pins for the Nemotron 560 ms and 160 ms, Silero v6.3 and small.en models.
- 2983425: Add the `silero`, `silence-timer` and `smart-turn` replay pipelines, their params rows, and model rows for Silero v4 and v6.3.

### Patch Changes

- ef5f800: Reserve the noisy mixes of a speaker gate's enrolment clips (`<enrol id>/…`) from scoring, as well as the enrolment clips themselves, so the calibrated always-listening rows are not scored on enrolment speech.
- Updated dependencies [8a69e02]
- Updated dependencies [2bda4c5]
- Updated dependencies [7a620f7]
- Updated dependencies [a3ceac0]
- Updated dependencies [612ee7f]
- Updated dependencies [305eb67]
- Updated dependencies [533d2ad]
- Updated dependencies [4d92774]
- Updated dependencies [2983425]
- Updated dependencies [8d4a666]
- Updated dependencies [612ee7f]
- Updated dependencies [9d4803e]
- Updated dependencies [e5d8d29]
- Updated dependencies [3d19ff3]
- Updated dependencies [6f19411]
  - @titan-design/app-paths@0.2.0
  - @titan-design/media-replay@0.1.0
  - @titan-design/speech-keyword@0.1.0
  - @titan-design/speech-stt@0.2.0
  - @titan-design/speech-vad@0.1.0
  - @titan-design/speech-vet@0.1.2
  - @titan-design/turn-detect@0.1.0
  - @titan-design/speech-tts@0.1.2
