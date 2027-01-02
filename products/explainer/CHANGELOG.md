# @titan-design/explainer

## 0.4.0

### Minor Changes

- d7e0bf5: Let a PR decision-brief run go through render and export with `explainer pr trigger --through export`. The default stop stays at the audition.
- 20797aa: Add the explainer audio library: `explainer audio import|gen|list`, an append-only `explainer.audio-ledger/v1`
  ledger (`LedgerEntrySchema`, `importAudio`, `readLedger`) whose import normalises each file to 48 kHz mono WAV and
  measures its loudness through ffmpeg, accepts only generated-own and CC0-1.0, and skips a file it already holds;
  plus a seeded procedural generator (`generateBed`, `generateSfx`) for a looping pad bed and click, pop, whoosh,
  chime and riser SFX.
- f9f48a6: Add pure audio-mix functions: speech intervals and a ducking gain envelope, SFX placement on cue words with a 0.25 s spacing guard, and 48 kHz voice laying, bed looping with a 2 s crossfade, edge fades and track summing.
- e9192c8: Add `cameraMotionRows(track, limits, shakes?)`: `camera:velocity` and `camera:jerk` rows that name the times a sampled camera track's frame-normalised centre or zoom speed, or its jerk, passes a limit, outside declared shake windows.
- 61b0c75: Add the camera-path check to L0 (TP-5887). `cameraPathFromMap` samples a compiled map track into a camera track with its key boxes and reveal windows, and `cameraPathRows` reports `camera:velocity`, `camera:jerk`, `camera:key-in-frame` and `camera:seen-before-reveal` through the existing camera rows. Thresholds, severities, the sample multiple and the assumed smootherstep easing live in `doctrine/qa/camera-path.yaml`. Every row is a warning, and `runL0` takes the camera input as an optional sixth argument; without it the rows stay dormant.
- f3e4228: Add a J13 "sounds spoken" row to the cold-viewer rubric, reported only, with a written-register canary.
- dbb4790: Add `explainer daily`, which runs the closed UTC day's daily-overview digest from gather on a $6 cap.
- 936892e: Let `explainer run --day` take `yesterday` (the previous UTC date), and print a stderr note when `--facts-from gatherDaily` reads the current, unclosed UTC day.
- 99a4af2: `explainer eval l0 --camera-track <file>` reads an `explainer.camera-track/v1` file and runs the four `camera:*` rows on it. `readCameraTrack` parses the file strictly into the camera-path input. Without the flag nothing changes.
- 5695108: Add `fileCards`, which builds a file card for each map file from code-read's `node.get` (loc, fan-in, fan-out with percentile and delta). A file the map folded into a `+N more` box gets no card and a `W-CARD-PRUNED` warning.
- 867fce6: Draw the finding-card kind on the composition page through ListFrame: severity sets the row's mark, status and round form the chip.
- 4eef97a: `eval writing` quotes the offending sentences, at most three with their beat, on each failing hallmark row, and `--json` carries them as `spans` on every gate row.
- 8057b71: Refuse a run whose judge model is the script model, and default the judge to a Codex model so the reviewer is not the writer.
- d64e03d: Report decorative gradients (more than one) and glow effects in a custom layer as a layer-build note; the layer still builds.
- a25ce3a: Reject audition spines whose block seconds miss the profile's runtime band or whose sentence lacks a contrastive and a consequential turn, so the sampler's retry names them.
- 0961671: Accept `plate: true` on a timeline beat; the composition page leaves that beat's stage background transparent.
- 3fd90b3: Add `explainer plate-cues`, which exports each beat's cue seconds as `explainer.plate-cues/v1` for plate authors and checks a plate log against them within one frame.
- fb9f4a5: Add a repeatable `--visual-path <glob>` option to `explainer pr trigger`. With it the trigger also starts a decision brief for every open, non-draft PR whose changed files match a glob, read from `titan-factory shepherd prs --json` and `gh pr diff --name-only`, so a visual PR gets its video without an owner hold.
- cbfbf80: Draw the proof beat: a command line and one row per check, each with a StateChip that turns from its base to its head state on the row's cue.
- 9700f4a: Q-W5 passes a promise asked as a question about "you" or "your", and the script guide opens on a puzzle and drops two lines of sentence and formatting advice.
- 6909548: Relax Q-V9 per owner round tp5721-qv9-sentence-length-r1: a sentence over the human 99th percentile (62 words) is an L0 error, and one of 26 to 62 words fails only when speech-vet runs and finds it unclean to speak, passing pending a hand vet otherwise. Both caps now live in `doctrine/writing-gate.json` `sentence-cap` (TP-5721 S3).
- 4cb338c: The rewrite plan directs hallmark-flagged sentences as cuts: `hallmarkHits` lists each naming-refrain, teaser, label-first and colon-tricolon sentence with its beat and row, `BeatDirective.cuts` carries them while the matching hallmark row fails, and the rewrite prompt tells the model to delete each quoted sentence or fold it into a neighbour, never reword it.
- dd4ea1b: Add `explainer runs`: lists every explainer-video run, newest first, with its own cost and wall time and the share of runs that have per-stage cost and runtime (TP-6185).
- 955ae44: The composition page draws the metrics-panel and scorecard beat kinds as a table (TP-6329). Each slot row is a table row carrying its reveal id and landing on its cue; a metrics row with no target draws no target cell, and a scorecard row shows its reason beside its call. The kinds fixture gains one hand-written beat per kind.
- a485827: Give the script stage guide the writing lab's long-line and style-rules blocks, and replace the one-idea-per-sentence advice with length that follows the step of reasoning.
- 7b7227b: Add `critiqueScore`: weighted contact-sheet critique scoring with hard caps and located top findings (TP-6275).
- 7e87869: Report measured speech rate as two reported qa check rows: `speech-rate-overall` fails outside the 150-190 wpm band and `speech-rate-beats` names beats over 250 wpm. A qa.json with no speech rate passes as "not measured".
- f9e8d81: Add `statCards`, which builds a stat card for each package box on the map from code-read's `packages.stats` (file count, internal, incoming and outgoing edges, cohesion, instability). A row whose package has no box on the map gets no card and a `W-CARD-PRUNED` warning.
- 19ded17: Expand a literal `{day}` in a bridge's `theater.dir` to the run's gather day, so each daily exports to its own folder instead of replacing the last one's video. A `{day}` bridge for a run with no gather day is refused, naming `--theater`, and an explicit `--theater` still wins.
- 8d11eca: Draw a verdict card's call as a ship, fix or avoid toned chip beside its heading, and drop the duplicated call prefix from the heading.
- 21b1538: Add `foldVideoReport` and `explainer run report --video <videoId>`: fold every run of a video into one cost report by run, stage and step, with `costUnknown` carried up and no file written (TP-6326).
- 49662da: `JudgeCall` takes an optional `images` list, and `createJudgeHarness` forwards it to both the claude-print and codex judges.
- e70488a: Add `runSheetCritique`, the image judge for contact sheets (TP-5886). It runs the four critique passes in a fixed order with every chapter sheet attached, voids and counts any finding that names no cell in `cells.json`, and sends a fifth canary call with a planted glow still. A run whose judge misses the glow is marked untrusted. The surviving findings feed `critiqueScore`. `SHEET_JUDGE` is claude-print opus with `max_budget_usd` 0.5 per call, and the run refuses a judge that is the script model. The rubric is `rubrics/sheet-critique.md`. `CAP_TAGS` is now exported.
- a1de634: Render sidecars (TP-2997). The render stage writes the script's chapters, the tts voice block and each stage's
  StepUsage (cost and wall time, from the run's stage records, with render's own row on the injected clock) into
  `render-manifest.json`. Chapters tile the video: the first opens at 0 and each ends where the next opens.
  frame-capture exports `stills()`, true-size PNGs of one page at chosen seconds, taken in time order on one page.
- 3b1fd21: Add `explainer eval writing --judge <config>` (TP-5721): a hallmark-judge call and a term-extractor call, with
  verbatim-quote checks and a canary, add `writing:hallmark-marks` (an error over 28 per 1,000 words, a warning over
  20), `writing:words-per-term` (a warning under 60) and `writing:terms-first-400` (report-only). Thresholds live in
  the `judged` block of `doctrine/writing-gate.json`; a failed call or an unmarked canary leaves the rows unmeasured,
  and an unmeasured hallmark row fails the verdict.
- f4c4b05: Add the writing gate and hallmark rows (TP-5721). `eval l0` gains Q-V16 (`writing:short-register`, an error),
  Q-V17 (one `hallmark:*` row per deterministic tell; the naming refrain is an error, the rest warnings) and Q-V18
  (`hallmark:named-before-defined`, an error). `eval writing` prints the same rows below the calibrated ones, and an
  error row fails its verdict. Thresholds and severities live in `doctrine/writing-gate.json`, which also makes
  `phrases` and `variety:connector-share` report-only.
- d30fde1: Add the L0 warning row Q-V19:term-spoken-shown: a term a beat declares in new_terms must be spoken in that beat, shown in its labels or chips, and cued within a second of its first spoken word.
- 00754e7: Add the report-only L0 row hallmark:motivated-before-named: the count of declared new_terms first spoken before 20 planned seconds of their chapter have passed.
- c15e9b0: `explainer run` takes `--plate <video>` or `--plate-beats <map.json>` and hands the plate to the render stage; the plate videos are stored as artifacts, so their shas enter the render stage's key.

### Patch Changes

- 1fbfe0f: Every GitHub request an Octokit client sends, and every `gh` process `execGh` or a factory runner starts, writes one line to the gh-calls v1 log with its caller. A 304 is marked `requests: 0`, a multi-request `gh` command carries its page count or `null`, and a call the agent-chat gh shim already logs is not written twice. session-miner's own copy of the logger is gone.
- 3d4a32b: Add `createJudgeHarness` to `@titan-design/agent`: one fresh, schema-bound model call on Claude (`claude-print`) or Codex, chosen by a `JudgeConfig`. It moves from the explainer unchanged, except that the Codex conversation namespace is now an option. `JudgeConfigSchema`, `JUDGE_PROVIDERS`, `judgeIdentity` and `judgeLabel` move with it. The explainer now imports them and keeps its own namespace (TP-7288).
- 52aa8ca: Sheet-critique cap tags use a closed vocabulary. `critiqueScore` normalises near-miss spellings such as `glow` and `gradient` to `glow-or-gradient`, so a judge's loose wording no longer slips past the 6.5 overall cap. An unknown tag stays on the finding and never triggers a cap.
- 6f922b2: Add `explainer ab --ar-result`, which runs the script stage per stored case and repeat and prints one `ar-result/v2` line each, stopping before a run that would pass `--max-usd`, and rename the L0 violation count `l0_error_rows` (TP-6305).
- 76af9d2: Add `arResultFor`, which maps one script-stage case run to an `ar-result/v2` line with the cold, rewrite, pace and cost guard metrics, the L0 gate and the violation counts (TP-6269).
- a5960ac: Add `keyBoxRows` and `revealRows`, which check a camera track: a key box must stay in the frame above the caption band while it is in play (`camera:key-in-frame`), and a reveal object must not be wholly framed before its cue (`camera:seen-before-reveal`) (TP-6319).
- 060a161: Share one `CameraSample` (`{ t, box }`) between the camera motion and framing rows, and export `keyBoxRows` and `revealRows`. Framing callers that passed `{ t, camera }` samples now pass `{ t, box }`; the rows are unchanged.
- b0e629a: Treat an empty `CODEX_HOME` as unset when checking for a Codex login, using the `codexHome` resolver from `@titan-design/session-read`.
- 0d6edb2: Show per-stage check verdict changes (flipped, added, removed) in `run report --compare`, in the table and the `--json` compare rows.
- 0b953ea: The daily reads its repos and decisions log from `<data dir>/daily/sources.yaml` when `--repo` and `--decisions` name none, and refuses to gather with no repos from either.
- c67ea7d: Add `explainer eval sheet`, which judges a contact-sheet directory with the sheet-critique passes and glow canary, prints the scores, caps, top three fixes and usd spent, and exits 1 on an untrusted run or, with `--min-overall` or `--gate`, a low overall (TP-5886). `critiqueScore` now also returns the `caps` that fired.
- eba02ee: Point the explainer render, qa and video eval suites at check names the stages emit, and test that every eval suite verdict names an emitted check.
- c60c4bc: Reject a gantt beat task whose end date is before its start date (TP-6224).
- feb1a27: Excuse camera jerk and velocity spikes whose finite-difference window overlaps a declared shake window. A jump on a shake's last sample no longer reports a `camera:jerk` time after the shake ends.
- 84b56be: The script guide no longer asks for short sentences with no nested clauses, which contradicted its long-line drafting block.
- 34af81d: A beat marked `plate: true` with a supplied plate behind it now counts as filled. Late-fill, content-fill and stage-empty skip it, because those gates measure the page DOM, which cannot see the full-frame plate. `explainer render` takes `--plate <video>` or `--plate-beats <map.json>`. The render stage's config takes a `plate` too. Both mark each covered beat `plate: true` and pass the plate to `renderVideo`. `explainer plate-cues` takes the same flags and checks plate lengths: it exits 1 on a plate that ends before its beat, or a cue past the plate's end (TP-6930).
- d2efbca: Reword the Q-W5 promise rule and repair hint to ask for the question the video settles, and fail promises that open with "By the end" or say "be able to".
- 71bc290: The qa stage stores the settled-moment occupancy tables it builds as an `occupancy` output (`occupancy/v1`), instead of dropping them after anchoring its findings. `qa.json` is unchanged.
- 02217b5: `renderVideo` takes an optional `plate`, one mp4 for the whole video or one per beat id. The plate is cut to the render's frames. The page is captured with alpha and composited over the plate before encode, so qa's encoded check scans the composite. The manifest records the plate track's sha. Without a plate the render is unchanged (TP-5715).
- fbdc4cc: Refuse a rewritten beat that adds a naming-refrain, label-first or teaser sentence the original did not have.
- 9aefaab: Report the eval writing verdict on every run's final script as a reported `writing` check on the rewrite stage, with its word count, bucket, gate fails, warnings and failing rows.
- 8f14f9c: Base a `--from` rerun on the named video's newest run that completed every required stage before `--from`, instead of the newest run of any video; the error names the video when none qualifies (TP-6238).
- 53ec1f9: Name the failed stage, up to five of its failed gates and the `failed/<stage>.json` record path when `explainer run` ends red, and the spend-cap stage and spend when it stops.
- f892d58: Add the VT §4 id checklist (`doctrine/section4-ids.tsv`) and a test that fails when a source with a craft file leaves a §4 id without a rule of that ref and layer. Complete `craft/talks-and-slides.yaml` for every talks-and-slides id (O1-O8, S1-S12, B1-B9, T1-T6, C1-C9). (TP-6349)
- 1f3cf61: The sheets stage cuts beat-aware contact sheets from the render's timeline, preferring the page's marks where the render published them, and stores one sheet per chapter as the tree output `contact-sheets`. Its ffmpeg sits behind the host's `ffmpeg` seam.
- 3c29a0c: Stamp a daily-overview video's sidecar subject, title, alias and series from the run's gather day instead of the script id, and write take `v<n>` for the run's position among the video's runs.
- fdbdd00: Scale each beat and block word cap, the re-time's seconds and the script prompt's quoted rate by the profile's voice rate, the speed the voice stage speaks at, so a fast-voice profile is no longer held to the rate-1 cap.
- beae887: Add `@titan-design/prose` with the explainer's text measures: `spokenText`, the register and writing measures with their human bands, and the span finders. The explainer now imports them; no measured value changes.
- 8f140f8: `explainer rewrite --speech-vet` records a vet that throws synchronously as an error verdict instead of failing the run.
- d66ba31: Raise `@titan-design/react-ui` to ^0.24.0. The console's round prose takes its `[text](url)` links from `MarkdownProse`'s own safe-URL policy instead of local linkers, and external links carry react-ui's "Opens in a new window" description.
- 155e29c: `active-work task list` prints one line per task and a count without `--json`; `--json`, MCP and HTTP output are unchanged. The explainer daily preset reads the `--json` envelope or a bare object.
- c778843: Add `yearStep`, an opt-in normalize step that reads 1900-2099 as years ("2026" is "twenty twenty-six"). The explainer uses it in place of its own copy.
- e5d8d29: Export `consoleInboxDir` and `scorecardStorePath` from app-paths and use them in place of the per-product copies (TP-5809). The console inbox spool now expands a leading `~` in `TITAN_CONSOLE_STATE` in yt-scout, and the factory's eligibility check expands a `~` in `TITAN_SCORECARD_STORE`; the other resolutions are unchanged.
- 99e0c99: Keep a beat's derived page hints under a slots pin (TP-5991). A pin replaces slots only, so render, pinned by resolve's
  `generated-slots`, now keeps `qaLeadLine` on verdict cards and `headingYields` on lists past three rows, and its
  lead-line set matches the one qa reads.
- ac2842b: Decide a held beat once. tts truing, the custom-layer check and qa's static-window excuse a beat whose resolved band is held or that the script holds by `heldS`; G12, Q-D18 and the still seed count `heldS` only.
- 20b42dd: A custom-layer rebuild is now checked against the rules of its own gate and every earlier one before it is accepted, so a later rebuild that brings back an own font or a literal-second cue fails instead of being cached.
- 93a1dd8: The QA page server answers 404 to a request path with a malformed percent-escape instead of crashing the process on an unhandled rejection.
- 3491af2: The script-time lints (Q-D15, Q-D20, Q-D21) read qa's tokeniser, series chrome set, word caps and first-motion line from the timing gates instead of holding copies, so a changed gate moves the prediction with it. No behaviour change.
- d6256fd: Revert a rewritten chapter that turns a passing hallmark row red, naming the row, so a rewrite no longer adds a hallmark unnoticed.
- 36d6a73: Derive each beat's settled and step page marks from the compiled timeline's reveals, so a page can report marks without registering them in its animation code (TP-6278).
- 974ad9e: Pass Q-W4 only when a body chapter's beat speaks at least half the content terms of its user_value text, and have the Q-W4 repair hint quote the unspoken text and the beat to say it in.
- 4834068: The audition sample prompt now states the profile's runtime band for the block seconds and the contrastive and consequential words the spine sentence must contain, matching what the outline gate checks.
- 88b696a: The script-time cue clock, split cut, repair hints and fill floor now time speech at the profile's voice rate, as the word budgets already do (TP-6511).
- 8b8d27e: Script-time predictions of a verdict card now match the drawn card: the heading drops its `<call>: ` prefix and the call chip's words are counted.
- 4f4d348: The rewrite prompt names the cue word in each cut sentence that holds one, and tells the model to fold that sentence instead of deleting it.
- 7a51f58: The rewrite pass plans a beat's sentence lengths from the words its cuts leave, and no longer refuses a deleted cut sentence as too short.
- fc9ad28: `pr-overview` trigger: with `--visual-path`, a failed or unparseable `shepherd prs` read now skips only the visual-path targets, so owner-gate briefs still start (TP-6649).
- 6cc2430: Split the `talks-T1` headline rule so that sentence case, no full stop and phrase breaks reach the build prompt as `talks-T1.2`. `talks-T1` keeps the half that the Q-D7 lint covers.
- 39b87eb: The term-spoken-shown, motivated-before-named and named-before-defined checks share one term matcher, so a hyphenated term and a multi-word term are found the same way by all three.
- 2cb7366: Publish the page's `__titanMotion.marks()` as a `marks` artifact from the render stage, naming each mark's beat by its timeline id, so the contact sheets are cut by the page's marks without a pin (TP-6675).
- 5276c96: Count hyphenated and apostrophe `new_terms` such as "self-attention" in `hallmark:motivated-before-named`.
- a4e78de: `eval l0` and `rewrite measure` record each 26-62 word sentence that speech-vet did not vet, for a later hand vet. `eval l0` adds `unvetted_sentences` to its `runs.jsonl` record; `rewrite measure` writes `before.unvetted.json` and `s<k>.unvetted.json` beside the L0 files.
- 3d20916: `eval l0 --camera-track` now refuses a track whose `sampleRateMultiple` differs from the camera-path doctrine's.
- 150376e: The workflow qa stage skips late-fill, content-fill and stage-empty on beats marked `plate: true` when its render used a plate.
- 92d5187: `pr-overview` trigger: with `--visual-path`, a failed or unparseable `shepherd prs` read now prints a warning with its cause on stderr (TP-7238).
- 30c3e14: The script guide now carries the headline style `talks-T1.2` (sentence case, no full stop, break at a natural phrase), and the script stage is re-keyed so cached drafts are redone.
- 697ef27: A rerun that inherits a per-beat plate keeps each plate on the script beat it sat on in the base run, and fails naming the script beat when the rerun no longer has it. Before, a dropped beat shifted every later plate onto the wrong beat.
- f968652: The rewrite guard no longer reports a lost list item when the labels carry the noun of a verb-led first item, such as "restart" for "triager picks restart".
- Updated dependencies [1fbfe0f]
- Updated dependencies [d8294fb]
- Updated dependencies [45c8371]
- Updated dependencies [2a962cf]
- Updated dependencies [5698b3f]
- Updated dependencies [3fe2120]
- Updated dependencies [3d4a32b]
- Updated dependencies [81668be]
- Updated dependencies [8a69e02]
- Updated dependencies [0de5073]
- Updated dependencies [d2b5dc7]
- Updated dependencies [beff4cb]
- Updated dependencies [ef807d8]
- Updated dependencies [bd68bea]
- Updated dependencies [336296b]
- Updated dependencies [45c8371]
- Updated dependencies [66eef82]
- Updated dependencies [838103e]
- Updated dependencies [29b3b5f]
- Updated dependencies [d37aad7]
- Updated dependencies [f012a1b]
- Updated dependencies [7b87daf]
- Updated dependencies [078ae3a]
- Updated dependencies [65484c3]
- Updated dependencies [a69e307]
- Updated dependencies [488b03c]
- Updated dependencies [ecdddab]
- Updated dependencies [566e671]
- Updated dependencies [f9e8d81]
- Updated dependencies [aabd6cb]
- Updated dependencies [25f5d83]
- Updated dependencies [893d4e7]
- Updated dependencies [73cd2ea]
- Updated dependencies [9353f86]
- Updated dependencies [beac1f4]
- Updated dependencies [7ab2732]
- Updated dependencies [0f685b4]
- Updated dependencies [e0773f4]
- Updated dependencies [8cca58d]
- Updated dependencies [8231dca]
- Updated dependencies [d77960e]
- Updated dependencies [8286432]
- Updated dependencies [dc4eb2c]
- Updated dependencies [8fb9ab8]
- Updated dependencies [4ed6420]
- Updated dependencies [bbe129b]
- Updated dependencies [beae887]
- Updated dependencies [9cffd95]
- Updated dependencies [5d0fbc4]
- Updated dependencies [1b4950a]
- Updated dependencies [9814bf3]
- Updated dependencies [0ca161b]
- Updated dependencies [20266a3]
- Updated dependencies [a56d49d]
- Updated dependencies [4d92774]
- Updated dependencies [dcfbadd]
- Updated dependencies [67dd3fc]
- Updated dependencies [c55981b]
- Updated dependencies [a87852f]
- Updated dependencies [6e78e9d]
- Updated dependencies [904fabb]
- Updated dependencies [a4bba3a]
- Updated dependencies [9564175]
- Updated dependencies [a829037]
- Updated dependencies [d8db889]
- Updated dependencies [664b7b0]
- Updated dependencies [3f7a333]
- Updated dependencies [c99e96c]
- Updated dependencies [17f0773]
- Updated dependencies [a1de634]
- Updated dependencies [c778843]
- Updated dependencies [d857d6a]
- Updated dependencies [cd0690f]
- Updated dependencies [b937077]
- Updated dependencies [17d1110]
- Updated dependencies [e5d8d29]
- Updated dependencies [83ed2aa]
- Updated dependencies [37bd17f]
- Updated dependencies [3d19ff3]
- Updated dependencies [e4b0a2c]
- Updated dependencies [f2f05b4]
- Updated dependencies [d6e2083]
- Updated dependencies [e323c3e]
- Updated dependencies [9710845]
- Updated dependencies [9486204]
- Updated dependencies [aa619b4]
- Updated dependencies [39c5bfb]
- Updated dependencies [01794e9]
- Updated dependencies [2eeeb54]
- Updated dependencies [ae5eb48]
- Updated dependencies [88a2e58]
- Updated dependencies [2b28874]
- Updated dependencies [de5c481]
- Updated dependencies [dcdbf88]
- Updated dependencies [cf5a9c4]
- Updated dependencies [22c5ed3]
- Updated dependencies [7165390]
- Updated dependencies [4ab63eb]
- Updated dependencies [d458ecb]
- Updated dependencies [97c8e19]
- Updated dependencies [4d9dae4]
- Updated dependencies [0b5b79c]
- Updated dependencies [3b221bb]
- Updated dependencies [845a401]
- Updated dependencies [4b9ee2e]
- Updated dependencies [e8085a5]
- Updated dependencies [3d63aad]
- Updated dependencies [a9ad76f]
- Updated dependencies [edd49e2]
- Updated dependencies [d0b9edf]
- Updated dependencies [efa6e58]
- Updated dependencies [f34bb79]
  - @titan-design/github@0.14.0
  - @titan-design/agent-dispatch@0.11.0
  - @titan-design/agent@0.8.0
  - @titan-design/agent-protocol@0.11.0
  - @titan-design/app-paths@0.2.0
  - @titan-design/session-read@0.18.0
  - @titan-design/autoresearch@0.2.0
  - @titan-design/store-sqlite@0.6.0
  - @titan-design/code-graph@0.20.0
  - @titan-design/owner-queue@0.9.0
  - @titan-design/frame-capture@0.3.0
  - @titan-design/graph-layout@0.3.0
  - @titan-design/pm@0.12.0
  - @titan-design/prose@0.1.0
  - @titan-design/workflow@0.15.1
  - @titan-design/speech-stt@0.2.0
  - @titan-design/code-read@0.4.0
  - @titan-design/speech-vet@0.2.0
  - @titan-design/evidence@0.6.0
  - @titan-design/hitl@0.10.2
  - @titan-design/render-qa@0.1.1
  - @titan-design/speech-tts@0.1.2

## 0.3.9

### Patch Changes

- 58034f4: Remove two exports only their own tests used: the explainer beat worker registry and active-work's forgetPreserved (TP-5794).
- 7bb20b1: Delete the unused history miner and its test (TP-5816).
- ff47a29: Stop exporting 81 symbols that only their own file uses.

## 0.3.8

### Patch Changes

- Updated dependencies [d025aac]
- Updated dependencies [ce68429]
  - @titan-design/pm@0.11.0
  - @titan-design/owner-queue@0.8.2

## 0.3.7

### Patch Changes

- Updated dependencies [9778eb4]
  - @titan-design/github@0.13.0

## 0.3.6

### Patch Changes

- Updated dependencies [8485c89]
  - @titan-design/workflow@0.15.0
  - @titan-design/hitl@0.10.1

## 0.3.5

### Patch Changes

- Updated dependencies [239d96b]
  - @titan-design/pm@0.10.0
  - @titan-design/owner-queue@0.8.1

## 0.3.4

### Patch Changes

- Updated dependencies [5346139]
  - @titan-design/owner-queue@0.8.0
  - @titan-design/pm@0.9.0

## 0.3.3

### Patch Changes

- Updated dependencies [fc303a7]
- Updated dependencies [d497596]
  - @titan-design/pm@0.8.0

## 0.3.2

### Patch Changes

- Updated dependencies [1f5ed48]
- Updated dependencies [46ae5e5]
  - @titan-design/owner-queue@0.7.0
  - @titan-design/pm@0.7.0

## 0.3.1

### Patch Changes

- Updated dependencies [feec10d]
  - @titan-design/pm@0.6.0

## 0.3.0

### Minor Changes

- 72b0a1e: Q-D7 assertion headlines (TP-4328). Every beat's `visual.assertion` must be a claim, a subject and a finite verb in at most ten words, and when the beat carries `authored` it must be written before the narration. The verb test reads speech-g2p's part-of-speech tags, so it costs no model call. Failing rows get a repair hint naming each defect. A new `talks-ST11` craft line tells the planner to plan each headline first, and the planner guides carry it.
- dfcb141: `eval cold` now scores a roll call's bare items in code. A list beat of three or more items, at least half of them spoken without one gloss word in any clause of the chapter, has each bare item scored 0 (`named only in a list`), whatever the viewer answers. A single bare item among glossed siblings is still graded from the answer. Cold questions also ask "what is X?" (kind `spoken-term`) for each `video.glossary` name and each spoken identifier such as `F7`, at the beat that first speaks it, unless a new item's label at or before that beat already names it. An unexplained spoken term counts as an undefined item. `ColdInput` takes an optional `glossary`, read from both spike and script/v1 files. The eval_version changes.
- b4bbc0d: `eval cold` scores reader gaps from the spoken words only (TP-3807). Both cold prompts now show each beat's spoken words and end, never the on-screen labels, since the reader-gap labels come from readers who had the narration only. Spoken terms are asked "what does X mean here?" in a call of their own per chapter, under the new rubric `l1-cold-spoken.md`, which does not count a sentence that only uses the word as a definition; that call has its own canary. A term inside a longer new label ("I2 verdict at head") is now asked on its own. `ColdChapter.canary` becomes `canaries`, one a call. `playbackTranscript` is renamed `spokenTranscript`. The new `readerGapScores` scores each labelled reader-gap group at its items' first questions, and `eval cold --labels <file>` prints it per run. Viewer-agreed terms are asked as `viewer-term` questions, and their zeros go to new `undefined_terms` and `undefined_terms_per_minute` columns, not `undefined_items`, so the chapter bars stay comparable with earlier runs; `cold-chapters.tsv` gains those columns, so write to a fresh bench. The eval_version changes.
- 2590789: `eval cold` now asks about the spoken terms that cold viewers cannot define. Before the scoring runs, three fresh viewers each read the whole video's playback (rubric `l1-cold-terms.md`) and list the terms they could not define from it. A term is kept when at least two of the three runs name it, with case and plurals folded together. It is asked in the form the narration first speaks, at its first spoken beat, as a `spoken-term` question. The pass writes an `L1-cold-terms` run record holding its spend. If a terms call fails, the command exits 1. `coldTerms` is exported. The eval_version changes. The `paceBeats` wrapper is removed; use `paceInput(...).beats`.
- 6eb3dd6: A repo run's companion links now resolve end to end. Resolve reads the script stage's `chapter-links` when the run has them and fills each `companion-link` beat's `slots` (`title`, `section`, `href`) from its chapter's link. A card whose chapter has no link is noted and left for template fill. Export links the `companion` artifact into the theater folder as exactly `companion.md`, beside the video, whether or not `bridge.json` lists it, so the relative `companion.md#<anchor>` hrefs open the right section. The resolve stage version changes to `pp7` and the run workflow version to `tp4107`.
- 78635e6: A custom layer that fails the compile gate gets one repair round through agent-chat. The `beat-builder` profile (a config value) gets the packet, the failing module and the error on stdin, writes `<beat>.tsx` into a scratch dir under the run dir, and the gate runs again. The agent's spend is priced from its transcript, found by the roster's session id, and joins the build's usage; its session id is kept as `repairSessionId`. A repair that still fails stays `needsRepair` with its spend and is not cached. Repairs run only when the host passes a `layerRepairer`; they turn on by default after TP-2608 ships the TSX `beat-builder` profile.
- 5fd5990: Adds the 6×6 anchor grid and the per-mark occupancy table (TP-4015). `anchorsForBox`, `expandAnchors` and `placeSlots` address the frame by anchor, `buildOccupancy` maps each settled mark's anchors to element ids (DOM, declared custom-layer anchors, or the pixel 6×6 fallback), `collisions`, `emptySpace` and `anchorFindings` read it, and `writeOccupancy` writes `occupancy.json` next to `qa.json`. A script's `visual.anchors` now also takes a `B2:E5` range.
- 072f0ce: The `audition` stage now samples, scores and picks (TP-4010, PP-8). After the material map, one verbalized-sampling call returns k spines (the profile's `audition.k`) with stated likelihoods, under different structures where enough fit. Each spine is scored by code (fit, coverage, tension, range, freshness) and by the reported-only cold-viewer rubric, and the agent picks the highest code total with no owner gate. `audition.json` keeps every candidate, its scores, the pick, the margin and the runner-up, and the stage notes name the runner-up. With 0 candidates the profile's fixed order leads the pool and the reason is recorded; an undecided structure only tops the pool up to k. The stage stops at the storyboard, and its key now covers the sampling model and the judge.
- 45ef409: Voice each beat at its beat type's speech band (TP-2670). The tts stage now reads the `resolved` artifact for each beat's band and calibrates Kokoro's speed (speech-tts `calibrateSpeed`) to that band's words a minute times the profile's voice rate, then trues the beat from the calibrated take. The bands (story 195, concept 175, code 160, takeaways 180 wpm; caps 3.2 / 2.8 / 2.3 / 2.8 words/s, held 1.5) move into `doctrine/speech-bands.yaml`, which the word budget reads too. `voice.json` (`explainer.voice/v2`) records each beat's band, target rate, speed and measured rate, and the take cache keys on the target rate.
- 22640cc: Add the beat-spec registry (TP-2867): `doctrine/beats/` holds one `beat-spec/v1` per vocabulary beat, including fifteen new review and briefing beats (`verdict-card`, `change-group`, `diff-map`, `finding-card`, `proof`, `frame-flow`, `replot`, `sim`, `rule-diff`, `kanban-flow`, `gantt`, `forecast`, `history-why`, `attempt`, `companion-link`). Each spec names a zod slot schema in `BEAT_SLOTS` and an emphasis contract: the slot lists a cue may target and the treatments its template may pick, with no default. `loadBeatSpecs`, `beatSpecFor` and `parseBeatSlots` reject an unknown beat or a bad slot, and `checkBeatSpecs` checks the registry against the vocabulary. The pr-overview, paper-summary, daily-overview and repo-tour profiles use the new beats, and planner guides gain a beat index.
- 8480f18: Add the per-type beat systems (TP-4007): `doctrine/beat-systems/` holds nine `beat-system/v1` files (`bluf`, `cl-order`, `example-first`, `martini-glass`, `journey-of-attempts`, `chapter-question`, `countdown-rung`, `lab-cycle`, `board-walk`), each an ordered beat pattern that plays inside a structure's blocks. Profiles bind them per macro under `structure.systems`, optionally scoped to blocks. `loadBeatSystems` rejects a system or step beat outside the vocabulary, `beatSystemFor` rejects an unknown system, `placeBeatSystem` lands steps in order, and `checkProfiles` reports an unknown or unplaceable binding. Planner guides list each bound system with its steps.
- b9ef233: Add Q-E20, a claims check: `claimsCheckWith(facts)` fails a beat that names a pull request or task no gathered fact holds, or says a count no cited fact backs, and names the nearest fact. Without facts it emits a passing warning row. A `Found:` repair hint lists the failing beats' claims.
- 53f5f75: Custom layers are built by claude-print by default. When a host sets no `beatWorker` and a `claude` binary is on the host, the resolve stage builds each custom beat with one sonnet `claude -p` call. The call uses `doctrine/builders/custom-layer.md` as the system prompt. Spend is priced from tokens, not from `total_cost_usd`. Every build must pass an esbuild compile gate with an import allowlist; a build that fails is marked `needsRepair` with the error. A build that passes is cached by packet key across runs, so a script or facts edit does not rebuild a beat whose packet is unchanged. `beatWorker: null` turns building off. With no worker, custom beats are still left unbuilt with a note.
- 960fe9a: Adds `clippedText`, a pure QA check over measured text lines and every clipping ancestor (painted or not) that reports a `clipped-text` error for each element with a line cut off. It covers a three-line headline in a band sized for two, which the bridge's QA missed because the band had no background (TP-4104).
- 2ac1805: Add the five cold-viewer rows J8 to J12 (motivation, clarity, novelty across the series, memorability, visual consistency) to `rubrics/l1-script.md`, scored by `runColdRubric` with verbatim quotes and a rotating canary per row. `eval cold` and every `explainer run` record them, and `scoreCandidates` scores each audition candidate. They are reported only: no score, missed canary or failed call can fail a run, gate a stage or change an exit code.
- fec0a8d: Add `compileTimeline` and `writeTimeline`: a storyboard plus an optional words.json compile to the composition page's
  `timeline.json`, with heard durations and beat-local cue seconds, or planned durations and `provisional: true` without
  words, and slots parsed by `BEAT_SLOTS`. Storyboard beats gain optional `cues` (`word` or `word#n`).
- d743268: Add the composition page (TP-2991): one built Vite page under `src/composition/` that loads `timeline.json` from `?timeline=`, mounts react-ui 0.23's `MotionProvider` on a `seekClock` and resolves each beat's `kind` through a registry that parses its slots (the `hook` kind takes `BEAT_SLOTS.hook`). The registry's `catalogue` beat renders `FileCard`, `SchemaCard` and `Annotate` live, and a `provisional` timeline is stamped DRAFT. `pnpm build:page` builds it into `dist/composition/`. A runtime-loaded timeline renders the same MP4 bytes as the fixture imported at build time, and an unknown kind fails the page.
- d81da9a: Add beat-aware contact sheets: `cutCells` cuts stills by beat kind and measured cue times (or page marks), `explainer sheets` tiles them with a label strip into one sheet per chapter, and `contentFillFindings` gates beats whose content spans under 60 % of the frame width.
- 77eb7ec: QA checks text and chart-mark contrast against WCAG thresholds the gate profile carries (4.5:1 text, 3:1 large text at 24 px, 3:1 chart marks), and resolve lints chart series told apart by colour alone. All three are reported until `CONTRAST_GATE` is switched on.
- 2e4351b: The `explainer.resolve` stage builds custom layers. Each beat that resolves to `layer: "custom"` gets a layer packet. Its build runs as a `mapItems` item keyed by the packet and the builder (`packetKey`), so a replay reuses every build whose packet is unchanged. The built layers are stored as a `custom-layers` tree. A pinned `custom-layers` tree, or a script with no custom beats, runs no builds. A host's `beatWorker` does the building; with no worker set, custom beats are left unbuilt and a note says so. Resolve also reads `facts`, and its stage version changes, so cached resolve runs miss once.
- dfe48fb: Add the emphasis mapping contract and the emphasis-target gate (TP-4016). `emphasisCues` and `targetsForSpan` map a span of a beat's script, as a word range or a time range, to the `cue.target` element ids it covers. `emphasisTargetGate` fails any emphasis cue that resolves to no element of its beat, to more than one, or to an element laid out off the frame. Given the mark frames either side of a step, it also fails a step that leaves its target unchanged on screen. Script beats gain an optional `visual.beat` beat-spec ref, which the gate resolves targets against. How the element is emphasised stays with the beat template; the gate checks only the mapping.
- c53fa95: Add `explainer eval writing`: score a script at $0 against `doctrine/writing-check.json` at its own length bucket, grouped by dimension, with offending spans. Exit 1 only when a gate row fails.
- 045d9aa: Add `gatherArticle`, the paper-summary profile's gather stage: `facts.jsonl` from an article's text, with claims and numbers kept only when their quotes are verbatim and short, and every captioned figure's table data extracted for re-plotting. Add `paperPublishEligibility`, which runs the profile's `figures-replotted-from-data` and `quotes-short` checks over a video's `beats.json`. Passing makes a video eligible to publish; publishing still needs an explicit owner ask per video.
- 133b6d7: Add `gatherDaily` (TP-2612) and its task-snapshot source (TP-4023) for the daily briefing. `gatherDaily` reads one UTC day: PRs opened and merged per repo through `gh pr list`, top-level Claude Code sessions active in the window through `session-read`, and the day's task deltas (`opened`, `closed`, `moved`, `owner-gated`) from `readTaskSnapshot`, which lists an initiative's tasks read-only through the active-work CLI, stores the day's `task-snapshot/v1` in the explainer's data dir, and diffs board columns against the latest earlier snapshot. Every item id comes from its source (repo and PR number, session id, task id with the change), and items are sorted by id, so two runs write the same `digest.json`. `DigestSchema` items gain an optional `change`. `explainer run --facts-from gatherDaily --type daily-overview [--day --repo --transcripts --initiative]` writes `digest.json` and `facts.md` under `<data dir>/gather/<type>/<day>/` and starts the run from that facts pack; the type's profile must list the adapter in `inputs.adapters`, and `--dry-run` stops before any stage.
- c2e46f5: Add `gatherPr`, the pr-overview profile's gather stage body: it writes `facts.jsonl` from a PR's diff, its reviews and comments, and the code-graph calls between its changed files at the head commit, with content-derived fact ids and coded refusals (`PR_GATHER_CODES`). Add `explainer pr gather` (on request) and `explainer pr trigger [--dry-run]`, which starts a decision-brief only for PRs Shepherd holds at the owner's visual gate (`visual-gate2`). The explainer now depends on `@titan-design/code-graph`.
- d332684: Add `gather` as the workflow's first stage (TP-4078): it runs the profile's gather body (`gatherDaily`, `gatherPr` or `gatherArticle`) and its facts feed the audition and script. A `gatherPr` gather refuses a moved head and stores a `code` artifact for resolve's code citations. `explainer pr trigger` now runs a decision-brief run from gather to audition and re-reads the gates before each start; `explainer run --facts-from gatherArticle` takes `--article` and `--claims`.
- f93eae1: Export `guidePlan` and give it an optional `spine`: the guide then ends with each act's spine rows and the item ledger. `explainer guide plan --spine <spine.md>` wires it.
- 2252fe3: Add the listener-questions probe (TP-4080): a fresh listener hears each chapter once and lists every question it leaves unanswered, tagged by sentence. The result (`ListenerResultSchema`) counts questions per sentence and chapter, density, and flags lists spread over two or more sentences, terms used before they are set up, and fragments. It runs as an opt-in reported check on the script stage (`explainer run --listener-questions`, `--listener-threshold`, default off) and on a script file (`explainer eval listener`).
- 8474eee: M3-pre (`explainRoutes`) now reads an item's gloss from the clause its own cue word is spoken in (items that share a cue fall back to the clause naming them), and counts a spoken number as a gloss word unless it restates a digit on the label. On the v4 script it routes script-method's ten beats. `PaceItem` gains an optional `cue`. The L1 item judge no longer asks "explained?" of a PROMISE beat's items, and asks a CAVEAT beat's items why the picture holds without them; the new question changes the `L1-items` eval_version.
- c6d0faf: Add the `audition` stage's first steps (TP-4008, PP-7): `explainer.audition` writes `material-map.json` from the facts pack (markdown table or JSON lines) and a type profile, with no model call. A cue lexicon marks claims, tensions, changes, quantities, time series, mechanisms, flows and parallel items; one deterministic rule per `vocabulary.yaml` signal says which hold and which facts carry them, and `elegant-idea` is listed as a gap. Every registered structure's fit predicate is scored on those signals and the profile's runtime, with its reasons; a predicate that turns on a gap is `undecided`, and the structures that fit and that the profile allows are the candidates. The stage key covers the facts sha, the profile's version and content hash, and the structure registry's hash. `audition` is an optional first stage: `explainer run --from audition --profile <type>` or `explainer stage audition --in facts=<sha> --profile <type>`; a run from `script` skips it.
- f983a4b: The composition page gets the stage frame the doctrine beat kinds will draw in (TP-4276 P1): a chrome of headline,
  source line and `n/of` chapter, read from new optional `timeline.json` beat fields (`headline`, `chips`, `chapter`,
  `reveals`, `hints`); a stage box whose content throws when it overflows; and the spike's beat CSS. The registry is keyed
  by doctrine spec type, its views get `reveal` and `hints`, and `held` is the first stage kind. A test fences every spec
  type a shipped profile can emit as registered or on a `NOT_DRAWN` list with reasons. `pnpm --filter
@titan-design/explainer page:sheet` writes a first and a settled screenshot of each kind in `fixtures/kinds.timeline.json`
  and tiles them into one sheet. `hook` and `catalogue` render exactly as before.
- 2e28d32: Keep or revert each chapter of a rewrite round on its own (TP-3817 S9). Chapters are tried in order of their solo distance drop, each on top of the chapters already kept, and a chapter is kept only if it fails no more target rows, comes closer to band, fails no more error rows and turns no green protected row (contractions, colon reveals, not-x tails, semicolons, let's) red. `RoundReport.chapters` names the row each reverted chapter turned red; `chapterRefusal`, `PROTECTED_ROWS`, `ChapterVerdict` and `ChapterRefusal` are exported, and `roundRefusal` is gone.
- 8547871: Give pr-overview a spine source (TP-4097): a profile's optional `spine: { from: audition-pick }` makes the audition also write `spine`, its pick as a `spine/v1` story spine (`pickSpine`), so a run through the script needs no `--spine`. `explainer pr trigger --through script` opts a decision-brief run in to the script stage; the default stays gather then audition.
- cc28847: A type profile may name its render bridge (`bridge: <name>`), read from `bridges/<name>.json` in the per-user data dir for any `--data-dir`; daily-overview names `daily`. `explainer run --theater <dir>` links the export into a folder other than the bridge's `theater.dir`.
- 37a42ae: `explainer props` reports `scriptSha`, the run's script artifact sha, so a slot-edit draft can name its base.
- aa9daf2: `explainer props --mp4-sha <sha> [--json]`: the props panel's read model. It finds the newest run whose export linked that mp4 (or answers `found: false`) and gives each template beat resolve kept its spec, slot ref and slot JSON Schema, the filled value with owner overrides, the overridden fields, the ids its cues lock, its start, end and still time from the words artifact, and a `saveBack` flag that stays off until the render reads the template fill (TP-2992 S3).
- c6b679c: Q-V9 lets a narration sentence of 26 to 32 words pass when a speech-vet verdict reports it clean to speak: `voiceCheckWith(entities, { speechClean })`. Without a verdict the cap stays 25, and 33 words always fails (TP-3814).
- 87d53c5: The qa stage samples render-qa's 2 Hz sweep with its cue moments (variant param `sweep: false` keeps the cue moments
  only), and an outro beat settles 1 s before its end, ahead of its fade. It runs `frameDiffs` on the MP4 and
  `probeMoments` on the page, and gates `motion-happened`, `clipped-text` and `content-fill` (60 %) and reports
  `stage-empty`, each finding by beat and anchor. `qa.json` gains `sweep`, `framediff`, `probe` and `measured`.
- 54d376e: The qa stage runs render-qa's `mediaScan` over the MP4 through `QaEngine.mediaScan`, records it in `qa.json` as
  `mediaScan` (each black, silent and frozen stretch with the beats it overlaps), and reports `black-frames`,
  `silence-2s` and `frozen-frames` as checks that never fail the stage.
- bf6fee1: Run the qa stage in process: render-qa's cue-moment gate behind a `QaEngine` seam, the per-type gate profile in
  `doctrine/qa/gate-profile.yaml`, `qa.json` as `explainer.qa/v1`, and the `held-errors` and `mp4-duration` gates.
  The bridge retires `qa`: a host `bridge.json` that still has a `qa` block is refused.
  Late-fill skips lead-line beats (`qaLeadLine` in `visual` or the template fill's hints), as the spike's qa did.
- 417d7c4: The qa stage runs the DIRECTION timing gates (TP-2669) and gates `picture-change` (fails above
  `pictureChangeFailS`, 8 s by default; `picture-change-warn` reports a gap above `pictureChangeMaxS`), `static-window`,
  `cue-onset` and `reading-hold`, and reports the spike's G1, G7, G8, G9, G10, G12 and G13 as `direction-gates`.
  Thresholds come from the type profile's `pacing`, which gains the optional `pictureChangeFailS`, `cueOnsetS`,
  `readingCps` and `readingMinS`. `qa.json` gains `timing` with each gate, `static_window_count` and
  `picture_change_gap_max`.
- 1e3e2c9: `eval l0` reports the spoken register of a script against human explainer narration, as Q-V11 warning rows: number mentions (a run of number words is one mention), "you", "we", sentence length mean and CV, contractions, triads, colon reveals, "Y, not X" tails, semicolons and "let's". Each row warns when a script of 150 or more spoken words falls outside its band (`REGISTER_BANDS`); a shorter script reports values without warning. `registerCheck`, `spokenText` and `REGISTER_MEASURES` are exported.
- 4edb00b: Adds `explainer render <beats.json> --out <dir> [--audio <dir>] [--workers <n>] [--no-qa]` (TP-2992 S2): compiles the storyboard into `timeline.json`, builds the composition page once per page-source sha into a cache dir, serves it on loopback and renders `<stem>.mp4`, `captions.vtt` and `render-manifest.json`. Without `--audio` the render is a DRAFT; `--no-qa` records `qaGate: "skipped"`. Adds the root `pnpm explainer` script. `RenderTimeline.provisional` is now optional, matching the page's timeline schema.
- 586b24b: Add the render core (TP-2992 S1). `renderVideo` captures a served timeline page through `@titan-design/frame-capture` and writes `<stem>.mp4` (H.264 + AAC), `captions.vtt` and an `explainer.render-manifest/v1` with workers, frames, durations, the draft flag, `qaGate: "absent"`, a host block with no hostname or paths, and the shas of what it wrote. A render with no narration gets a sample-exact silent AAC track and `draft: true`. `assertDurationAgreement` refuses a page and mix that disagree on length; the partial mp4 is deleted and no manifest is written. Captions are ported from the spike: 42 characters or 8 words a cue, broken at sentence ends. No CLI or stage wiring yet.
- 7a0ebc7: `renderVideo` takes `qa: { mode: "gate" | "skip", gate }`. In gate mode it runs render-qa's cue-moment gate on the
  page before it mixes or captures anything. Held errors write `qa.json` and throw `QaRefused`, and no mix, mp4 or
  manifest is left behind. The manifest's `qaGate` is now `absent`, `passed` (with `qa: { heldErrors: 0, gateProfile }`)
  or `skipped`. A call with no `qa` option still records `absent`. The qa stage and render share the gate through
  `src/qa/cue-gate.ts`.
- 953d369: Run the `explainer.render` stage in process (TP-2992 S3): the template fill draws the storyboard under beat-NN ids,
  `compileTimeline` writes `timeline.json`, and `renderVideo` renders the composition page (with the style pack's CSS)
  behind the run type's QA gate. The stage stores `mp4`, `vtt`, `render-manifest`, `timeline` and the `page` tree qa
  serves; `workers`, `twoRun` and `noQa` are render variant params, `duration-agreement` gates the manifest and
  `two-run` is reported. qa now requires the render's `timeline` and its words-and-script fallback is gone. The bridge
  runs no stage any more: a host `bridge.json` with a `render` block is refused, naming where `build_sample.py`,
  `vite build` and `render.ts` went.
- 55c6c63: Add the repo-explainer structure stage: `enrichStructure` returns a `structure/v1` (repo-map levels, code-read centrality and reading order, entry points, code-graph `findCallPath` call paths as map flows, edge sources) and gives each fact its `centrality`, `reading_rank`, `module` and `shape_hints`, with `E-INDEX`, `W-INDEX-PIN`, `W-NO-INDEX`, `W-UNRESOLVED`, `W-NO-CALL-PATH` and `W-NO-PROTOCOL` diagnostics.
- b1f0b5d: Add the `resolve` stage to `explainer run`, between `eval` and `tts`. It maps each beat's `{function, job, content, route}` through ordered resolver tables to `{beat spec, component, framing, layer, anchors}`. A beat that matches no row is refused with a coded error, and there is no list fallback. Code beats are checked against a `code` artifact with evidence's `verifyRange`, so a line past the end of the file is refused before anything is written. Word budgets are capped per speech band (3.2 / 2.8 / 2.3 / 2.8 words a second, held 1.5) and per profile block. The emphasis-target gate is registered on the stage.
- cfdcdbb: Add the pilot sim model `review-rounds` to `SIM_MODELS`, with `doctrine/sims/review-rounds.yaml`. It is a seeded Monte Carlo over `prs` PRs where round 1 passes with chance `p1` and every later round with chance `q`, emitting `mean-reviews` and `share-5plus`. `fitLaterRoundPass(p1, share5plus)` solves `q` from a 5+ share, so the doctrine lists `share-5plus` in `fittedFrom` and a claim on it is `E-SIM-CIRCULAR`; the held-out `mean-reviews` takes the code ceiling as its tolerance, declared before any held-out check. The model refuses a `q` under `MIN_LATER_PASS` (0 would never end a PR) or a `prs` over `MAX_REVIEW_PRS`, so the resolve stage cuts such a beat as `E-SIM-NO-RUN`, and `fitLaterRoundPass` refuses a share that needs such a `q`.
- 9fafb87: Add `explainer rewrite <script> --judge <cfg> --out <file> [--format spike] [--rounds 1|2] [--speech-vet] [--report <file>]` and export `runRewriteCli`. It runs `rewriteScript`, writes the script/v1 result and its report, and exits 0 when every target row passes, 1 when one is still red, 2 on usage or parse errors. `--speech-vet` vets each 26-32 word sentence of the input and of every reply with local Kokoro and Whisper. `guardBeat` no longer counts the words of a number moved into an appended label as dropped content terms, so moving "5000 rows" to a label is accepted. The guard compares numbers in one numeric form, whether spelled or in digits ("twenty-eight" matches a "28 slots" label, "a hundred and ninety" matches "190"), and a cue on a number moved into a label lands on the label's noun when the line still speaks it. The planner guide now says to run `explainer rewrite` after drafting.
- b3b04b3: Add `guardBeat`, the per-beat guard for the voice rewrite pass (TP-3817). It rejects a rewrite that drops or reorders a cue, loses a new term, invents a number, or removes a number without carrying it verbatim in an appended label, and it enforces the sentence cap with an optional speech verdict. Also exports `numberSpans` and `overlongSentence`.
- 44f3719: Add `explainer rewrite measure`, a multi-sample measure of the rewrite pass. It rewrites each input n times (default 3), scores every output with L0 (with speech-vet verdicts under `--speech-vet`, as `eval l0` does), and reports each target row's mean, sample sd and n per input. Each cell is marked in band, closer than before, and decided or still within noise; each row gets its verdict under the revised done-when (every input closer, and the mean over inputs in band or within one pooled sample sd). It records the spend per run and in total, and `--max-usd` stops before a run that would pass the cap. Runs already written in `--out-dir` are reused and re-scored. `summarizeMeasure` and `measureTable` are exported, and so is `MAX_CROWDED_BEAT_SHARE`.
- 6c2c6b7: Add `rewriteScript`, the rewrite pass core for TP-3817. Each round plans register edits, makes one schema-bound call per directed chapter through an injected `JudgeHarness`, guards each beat, appends the labels for moved numbers, re-runs L0 and reverts any beat that gained an error row. A round is kept only when it fails no more target rows and comes closer to band. Round 2 works only on beats that still hold a triad or crowded numbers. A failed call leaves its chapter unchanged and is reported. Spoken numbers are spelled after the last round, and the report lists target rows before and after, rewritten, rejected and reverted beats, and spend per call.
- 720cc62: Q-V11 and the rewrite pass read row statuses from `doctrine/writing-check.json` at the script's own length bucket. A report-only or dropped row reports without warning; the rewrite protects gate and warning rows outside its targets (`protectedRows(words)` replaces `PROTECTED_ROWS`), and its beat guard refuses an added "no X".
- f89227b: Add `explainer run`: one video end to end as an `explainer-video` run on `@titan-design/workflow`, with `state.sqlite3` and a content-addressed artifact store in the data dir. The stages run in order as code steps: `script` (one model call from the spine and facts, parsed with `ScriptSchema`, one schema retry, up to two L0 repair calls), `rewrite`, `eval` (L0 with the spine lints, and pace), then `tts`, `render`, `qa` and `sheets` through a bridge host file kept outside the repo, then `export` to the theater folder. Each stage record holds its own timing, usage, retries, checks and output shas. `--from <stage>` reuses a base run's records at no cost, `--budget-usd` is a resumable hard stop naming the stage, `explainer run resume` picks a run up, and `explainer run report` writes `run-report.md` with per-stage wall time, usd, tokens, retries, cache hits, output shas and the bridged stages marked.
- 55facc9: Add `--samples n` to `explainer stage`, plus `explainer ab` and `explainer aa-floor`. They measure a model stage
  (script, rewrite) over n cached samples per case through `summarizeMeasure`, write an A/A noise floor σ per target row
  to the stage unit's notes, and judge a variant's difference within 2σ of that floor as noise, not a win.
  `summarizeMeasure` now accepts an input with no before.
- 5df9162: The script stage plans a script under the spine's structure (design-journey only when the spine names none) and stamps the run's profile on it; `parseScript` now rejects an unknown profile. The prompt lists each chapter's lead beat spec with its emphasis targets, and asks for `visual.beat` and a cue per target. Two new script-stage gates: `cues-present` fails a beat whose beat spec has emphasis targets and no cue, or a chapter whose lead beat is on none of its beats; `unknown-words` fails a spoken word the voice's g2p, the doctrine lexicon included, has no phonemes for. `cue-resolution` at tts fails a script of no cues when a beat names a spec with targets. Q-E20 now reads the gathered facts at every L0 call site (the script, rewrite and eval stages, and `explainer eval l0 --facts`), and its repair hint names the nearest fact.
- b51845d: Add the script/v1 profile fields (TP-4014): a beat's visual may give its `layer`, `framing`, grid `anchors` and `scene`, and a cue may end its emphasis span with `untilCue`. A script records the `structure` it was planned under; `parseScript` rejects one the registry lacks, and `explainer run` records `design-journey`. `signature_layer` is optional and no check requires it. Q-E15 now runs only for design-journey scripts and legacy scripts that name no structure. `cueElement` resolves a cue target to exactly one emphasis element.
- 311e238: The `sheets` stage runs in TypeScript. From the rendered MP4 and the script it writes the theater sidecar (`titan-console/video-meta@1`, v1 fields plus an `explainer` block with the video id, every run of the video, the profile, the script sha and the fingerprint), a 480 px poster 30 % in, and a `fingerprint` artifact whose per-beat layout key is `component/slots/anchors`. The video's run ids are part of the stage key. `explainer stage sheets --video <id>` lists that video's runs. A host `bridge.json` that still has a `sheets` block is refused, and the block must be deleted. A run pinned mid-pipeline must now pin `script` as well, because sheets reads it.
- 2821599: Add `sim-check` and cut failing sim beats at resolve. A `sim` slot's claim is now `{ fact, statistic, at }`: its value comes from a gathered `number` fact and its tolerance from `doctrine/sims/<id>.yaml`, so the script can no longer set `claim.value` or `claim.tolerance`. `simCheck` refuses a tolerance under three standard errors (`E-SIM-TOL-NOISE`), over a tenth of the claim (`E-SIM-TOL-LOOSE`) or on a `fittedFrom` statistic (`E-SIM-CIRCULAR`), and an unchecked sim whose narration states a number (`E-SIM-UNCHECKED-NUMBER`). The resolve stage sweeps and freezes each sim beat into a `sim-traces` artifact, drops every failing beat from `resolved` (listing it in `resolved.cut`, which tts skips), hashes the sim registry into `resolveConfig`, and adds the `sim-check` report and the `sim-cut-orphan` gate. Every resolve consumer reads the beats resolve kept (`keptBeats`: the script's beats less `resolved.cut`), so `slot-overrides`, `emphasis-target`, tts and its `cue-resolution` gate skip a cut beat rather than failing on it.
- 9acc85b: Add the sim kit's contract for `sim` beats, in TypeScript only. A `SimModel` simulates from the seed's `seededRandom` generator, and `runPure` refuses a model that reaches for `Math.random`, the clock (`Date.now`, `Date()`, `new Date()`, `performance.now`, `process.hrtime`) or `crypto`'s random calls. It also runs the model twice and refuses it when the two outputs differ, which catches any source it doesn't trap. `sweepSim` runs a model over one swept param and an optional facet, and refuses a param the base params don't own, seeding each point by its value so adding a point leaves the others unchanged. `freezeSim` validates the result as an `explainer.sim-trace/v1` trace (at most 64 steps a run) and keys it by the sha256 of its canonical JSON. `loadSims` reads `doctrine/sims/*.yaml` (`sim-model/v1`), and `checkSims` reports drift between it and `SIM_MODELS`.
- 4a1a55f: `gatherReview` reads a review's `explainer-skim.json` into `skim` facts (new kinds `actor` and `job`) and its lifetime `structural/graph-report.json` at the pin into `history` facts (new kinds `hotspot` and `silo`), warning `W-NO-SKIM`, `W-NO-HISTORY` or `W-HISTORY-PIN`. Adds the `skimFacts` and `historyFacts` parsers.
- c7d497d: Owner slot edits: `SlotEditSchema` (`explainer.slot-edit/v1`) and `applyEdit`, which refuses a stale base, an unknown or custom-layer beat and a slot change that drops an element a cue targets, and returns the new script and a field diff. `explainer edit check` prints the verdict and writes nothing; `explainer edit apply [--start]` stores the script and an edit ledger row under `<data dir>/edits/` and launches the linked run from resolve with the script and the base's custom layers pinned under a $0.25 backstop; `explainer edit list` lists a render's or a video's edits with their run status. `explainer run --edit <editId>` links the run into the ledger, and its report names the edit.
- 3d55a49: `explainer eval l0 --speech-vet` vets each sentence of 26 to 32 words with speech-vet over local Kokoro and Whisper and passes the verdicts to Q-V9, so the 32-word cap takes effect. Off by default; then, or when the models cannot load, the 25-word cap stays and one stderr line says so. A vet error counts as not clean. Adds `vetSentences`, `speechVerdict`, `withSpeechVerdict`, `vettableSentences` and `localSentenceVet` (TP-3829).
- 83a4023: Add the spine order and seat lints Q-E15 (journey before architecture, each step says why) and Q-E18 (each invariant is seated in a §4 mechanism or a fact id). Both run only when a spine is supplied; `explainer eval l0` reads one with the new `--spine <spine.md>` option.
- 5a288f3: Run each `explainer run` stage but `export` as its own `explainer.<stage>` child workflow behind a stage cache. The stage key hashes the stage, its definition version, its settings and variant, the input shas it reads and the sample index, never its outputs; the `explainer_stage_runs` table maps a key to its child run, and a key whose child is live or orphaned is adopted instead of started twice. Adds `explainer stage <name> --in name=sha [--variant <file>] [--sample k]`, `run --to`, `--pin name=sha`, `--variant stage=file` (`explainer.variant/v1`), `--sample stage=k` and `--video`, `{var.<name>}` tokens in `bridge.json`, and `run report --compare <runId>`. A run ends at the theater; a follow-up run from stored artifacts joins its base run's video, and every run's report lists the video's other runs and sums their spend.
- cd2e635: Each `explainer.<stage>` child run ends with a `checks:<stage>` step that runs the stage's deterministic checks; every verdict carries `gate`, a failed gate fails the stage, and reported checks only show in the run report's new Checks table. `bridge.json` `check` commands take `gate` (default `true`). `explainer stage --json` prints the record, verdicts included, even when a gate failed. Adds the `explainer-video` and per-stage ev units with frozen, sha-only cases.
- a93d327: Add `emptyStageRuns`, a QA check that errors when a beat's stage area holds no content box (decor excluded) for more than 3 s of measured moments, naming the beat and the span.
- e9f1559: Add the narrative structure registry (TP-4006): `doctrine/structures/` holds fifteen `narrative-structure/v1` structures, each with a fit predicate over material signals, airtime shares and its own spine sections. `design-journey` replaces `guides/spine-template.md`, and owner-FB1 is scoped to it. `loadStructures` and `structureFor` reject an unknown structure, and `checkStructures` checks vocabulary, signals, shares and blocks. `chapterOrder` now takes the structures and asks their fit predicates; heuristic profile rows drop `signal` and `minRuntimeS`, and `ChapterOrder.signal` becomes `fallback`. Type guides list each structure a profile may pick.
- 0bced6b: Add style packs and a voice band per profile (TP-4022). `doctrine/style-packs/` holds four `style-pack/v1` files (`paper-margin`, `night-drafting`, `mono-console`, `ember-desk`), each a selection of existing titan-design tokens by slot, checked against `doctrine/style-tokens.json`, the token names of react-ui's `tokens.css` pinned by `scripts/pin-style-tokens.mjs`. `loadStylePacks` rejects a pack that names an unknown token, puts the wrong kind of token in a slot, or names a channel whose look it would copy. Each type profile now carries `styles` (the packs it allows, and an optional house pack) and `voice` (a Kokoro voice id and rate); `checkProfiles` reports an unknown pack, a single pack where the series must vary it, and two profiles that share a voice band. A render variant's `stylePack` param puts the pack's content hash in the render stage key and hands the bridge `{var.stylePack}`, `{var.styleTheme}` and `{var.styleCss}`, so a new pack reruns render and never TTS.
- 491132b: The render stage's `timeline.json` now carries what the template fill drew beside each beat's slots (TP-4276 P0). `boardFromFill` returns `{ board, extras }`, where `extras` holds a `PageExtras` per storyboard id, in fill order: the fill's `reveals`, `chips` and `hints`, the `headline` (the beat's `visual.assertion`) and its `chapter { n, of, label }`. `compileTimeline` takes them as an optional `extras` side input and writes each beat's `reveals` as `{ target, part?, atS }`, with `atS` resolved from the reveal's cue word by the same cue resolver as the beat's cues. A provisional timeline places each reveal at its planned word time, scaled to the planned seconds. A reveal whose cue is never spoken throws, naming the beat. `TimelineBeat` gains `reveals`, `chips`, `hints`, `headline` and `chapter` as optional fields. With no extras the timeline bytes are unchanged.
- 458c44a: Run the `explainer.tts` stage in TypeScript (TP-2615, X6) instead of the bridge. Each beat is voiced by speech-tts Kokoro with `unknownWords: "fail"` in the voice band of the run's profile (a tts variant may set `voice` and `rate`), re-timed against the script (the `realign.py` port; its homophone map is `HOMOPHONES` in the lexicon), and trued to `max(plannedS, lead + speech + tail)` on a whole frame. The stage writes the WAV tree, `words.json` (per-beat `startS`, beat-relative `words`, and `absolute` word times on the video timeline) and `voice.json`. Takes are cached per beat under `sha(spoken, voice, rate, engine version)`. A `bridge.json` that still has a `tts` block is refused with what to move.
- e27b2fd: Add type profiles v0 (TP-2746): `doctrine/types/` holds repo-tour (the explain-repo default), repo-argument, pr-overview, paper-summary and daily-overview, and `doctrine/audiences/` the owner-internal and public-youtube packs. `loadProfiles` and `profileFor` reject an unknown profile, and `checkProfiles` checks vocabulary, structure, `mayRepeat` / `mustVary` and the publish guards. `chapterOrder` gives the tour's fixed chapter order and the story-structure heuristic's order for the others. `explainer guide types` generates `guides/planner/<type>.md`.
- c1c49c8: Add `explainer eval writing-calibrate` and `doctrine/writing-check.json`: per-row discrimination, human false-positive rates and per-bucket statuses for the Q-V11 rows, derived from a corpus manifest.
- 79190c4: L1 item judge: a cast line (every item's own clause names a person) is no longer asked "explained?", and a `default:` answer label after open questions is not asked at all; the open questions are asked only what they put to the owner. The rubric gains an "Owner question" bullet, so `itemsEvalVersion` changes. The M3 route list is unchanged.
- e54d545: Judge calibration round two (TP-4012, Q3): under `--max-density`, `explainer eval calibrate queue` adds 3 "Is this chapter clear enough to follow on one hearing?" items on top of `--size`, for the chapters nearest the bar on either side of it, with each chapter's listener density in the key. The new `explainer eval calibrate listener-labels` turns a submitted round into `listener-labels/v1` rows (a yes or no per chapter beside its density) for TP-4080's threshold.
- 73d37e1: `eval calibrate queue <manifest>` builds a blind queue of about 20 judge outputs (cold probe, cold-viewer rubric J8 to J12, L1 beats) from judged benches, mixed across judges, video types and verdicts, with holdout and owner-named cases left out. It writes the queue as an owner console round (`round.json`, one section a video) and keeps the judges' verdicts in a separate answer key. `eval calibrate agreement --key <key> --feedback <feedback.json>` scores each judge against the owner's labels and can record the result; a judge with no recorded agreement, fewer than 5 labels or agreement below 0.8 is refused promotion. `eval calibrate --labels` is now checked when the command runs rather than by the option parser, so the subcommands can run without it.
- 5272de0: Judge calibration round two (TP-4012): `explainer eval calibrate queue` asks audition pick-versus-runner-up pairs as blind A/B questions scored for the `audition-code` and `audition-rubric` pickers, screens items by listener density with `--max-density` (clearest video first), keys each entry with its judge's eval_version, and takes `--round`. `explainer eval calibrate agreement` pools repeated `--key`/`--feedback` rounds, counting an earlier round's item at another eval_version as stale.
- 050efb2: A repo run now writes a companion doc. `renderCompanion` renders `companion.md` from the gathered review facts: one section per repo-tour block, anchored by the block id, and an anchor per fact. `companionChapters` maps each script chapter to the blocks its spine rows play, and a chapter that merges tour blocks links the first one, so the tour and its review-digest cut link into the same doc. The script stage writes `companion` and `chapter-links` (`explainer.chapter-links/v1`) when its facts are gathered review facts; other runs are unchanged. A review with no SUMMARY facts warns `W-NO-SUMMARY`. The script stage version changes to `x5`.
- 954b81f: Add the first pieces of the voice rewrite pass. `numberSpans` and `triadSpans` return the spans the register rows count. `planRegisterEdits` turns failing register rows into per-beat directives: number mentions, lists of three, and a sentence shape planned under the vetted cap, plus a round-2 call that only fixes the numbers and triads left after round 1. `renderRewritePrompt` renders one chapter's prompt from the new `doctrine/guides/rewrite-v0.md`.
- 15f29ac: Four L0 warning rows from the ai-voice and content-standards research. Q-V11 gains `register:neg-synthetic`, which warns over 2.5 verbless "no X" negations per 1k words, and `register:downtoners`, which reports over 3.6 per 1k and never warns. Noun density gets no row because on the research corpus it flags the scripts the contractions and second-person floors already flag. `Q-W1:stake-30s` asks for the stake by min(15 %, 30 s) of planned time. `Q-F11:late-facts` flags a beat in the last 10 % of planned time that cites a new fact, except the close. Stage versions: script x13, eval x8.
- 86c115b: Seed the script stage from a stored draft (TP-4516). `explainer run --from script --pin seed-draft=<sha>` skips the draft call and its plan retry: it lints the stored draft at $0, then runs only the repair rounds its failing rows need, so a seed that passes every gate makes no model call. The seed's sha is part of the script stage key (script `x22`). The script stage now notes each call's kind and spend (`calls: draft $…; plan-retry $…; repair-1 $…`).
- 3b95f20: script/v1 beats take optional owner overrides: `visual.slots` (top-level slot fields that replace the generated values whole and win over every other slot layer) and `visual.tune` (tuning constants, carried untouched for now). The resolve stage's new `slot-overrides` gate refuses an override field the chosen beat spec's slot schema lacks or rejects, naming its path, and any override on a custom-layer beat. The emphasis-target gate reads slots with the overrides applied. A script with neither field resolves to the same bytes as before. The script stage never shows the drafting model either field, and a draft reply naming them loses them as `script-unknown-keys`. The resolve stage version moves to `p5c2`.
- 64dbf71: Three script-voice changes from the ai-voice research. Q-V11 gains two warning rows. `register:phrases` counts the phrases in `doctrine/voice-phrases.json`, a corpus-derived list of phrases our scripts say far more often than human explainers, against a human-creator band. `register:shortest-last` reports the share of beats that end on their shortest sentence against chance, and never warns. The rewrite plan names a directed beat's stock phrases while the phrases row fails. The rewrite guard refuses `closer-added`, a new short last line the original did not end on, and counts "a number of", "various" and "hundreds" as vague stand-ins for a moved number. The script stage's planner guide gets a specificity line (`register-AV3`). The L1 script rubric caps J6 for vague beats and J7 for moral or summing-up closers, so the L1 eval_version changes. Stage versions: script x12, rewrite x7, eval x7.
- 1840283: Resolve now sweeps each sim beat on the slots the template fill draws for it: the `slots` pin's entry, or the generated layer when there is no pin, with the owner's `visual.slots` on top. The sim beats are filled on their own before the cut, because the fill over the whole script needs the cut list. A sim beat with no sim slots to sweep is now cut with `E-SIM-NO-SLOTS`. Before this change it was left uncut and only noted as "not swept or checked". The reason the fill gave is recorded in `sim-traces` and the stage notes. `runSimPass` now takes `filled` (each beat's filled slots, or a problem) in place of `slots`, and `SimPass` drops `unslotted`. `explainer edit check` fills only the beats the base run's resolve kept, so an edit on a base with a cut sim beat is no longer refused. The resolve stage version changes.
- 4e7bb8d: The story spine takes an optional §9 list-shapes table (`parallel` by default, or `contrast`) and two new ledger kinds, `concept` and `left-out`. Q-E16 compares kinds only on parallel lists of three or more entries, and the item judge asks no list question about a contrast beat.
- 1aeafab: Add a per-beat spoken number budget to the Q-V11 register lint: a beat that speaks more than one number mention warns, naming the beat (TP-3813). The planner guide tells the planner to speak the one number that matters and show the rest.
- 076f55b: The planner guide gains a "Write it to be spoken" section: contractions, varied sentence length, one idea a sentence with room to run, "you" for the viewer, and "we" but never "I" for the narrator (TP-3816). A new `script-register` craft source carries `register-N6`, a script-stage line that states a contrast as its own sentence instead of a triad, colon reveal, "Y, not X" tail or semicolon (TP-3815).
- 72b0a1e: Spoken-track device lint (TP-4327). Q-V12, digits in a spoken line, is now an L0 error with a repair hint that shows the line with its numbers spelled. New Q-V14 fails a spoken line that carries a print device (parentheses, slashes, "e.g.", "i.e.", "etc.", "&", "%", unit symbols) or a file path, code token or acronym with no spoken alias. A lexicon entry or a `[word](/phonemes/)` override is an alias; a `[word](=reading)` declaration is not. Stage versions: script x13, rewrite x8, eval x8.
- efb5a21: The resolve stage stores the template fill's generated slots as a new `generated-slots` artifact (`slots` stays the owner's pin, which every fill at resolve now reads), so the emphasis-target gate now runs on every new resolve, and it adds a `template-fill` gate that fails on a refused beat and lists fallbacks. Compare element ids are numbered per label (a row's `id` and its new optional `alias`), matching the cue words scripts use, and a list drawn untitled because its chapter label is too long carries `hints.titleOmitted`. Resolve's stage version moves from `p5c2s2` to `p5c2s2f2`.
- aa50625: `fillScript` (and `fillBeat`) turns each template beat of a script/v1 and its resolved row into the storyboard slot props its beat spec's schema accepts: derived slots (or a pinned slots entry), then resolver slots, then the owner's `visual.slots`. Each element gets a `<field>-<n>` id and the cue word it lands on; a chapter's later list, verdict-card or issue-pin beat continues the lead's stage. A beat its fields cannot fill draws as a recorded list fallback, and a beat whose `visual.slots` leave the spec invalid is refused in a `FillError`. `BEAT_SLOTS` gains optional `list.rows[].lane`, `chart.title`, `map.title` and `issue-pin.title`. No stage calls the fill yet.
- 5757c13: Report measured speech rate first in the explainer QA: words a minute per beat and overall, flagging beats over 250 wpm and an overall rate outside 150-190.
- 20a5566: The render stage now draws custom layers. It bundles each custom beat's layer from the run's `custom-layers` tree into the served page, and the timeline beat names its module. The page imports that module inside `ready()`, so no frame shows the beat blank. A module that is missing or fails to load stops the render, naming the module. QA's occupancy tables now place each layer on the anchors it declares.
- 0448058: Add the timed human check kit to `eval-owner`: `prepareTimedSession` writes per-chapter question sheets that match the cold probe's item questions plus a 1-5 overload row, `recordTimedSession` writes the answers to `owner.tsv` under scope `timed:<chapter>` before the key opens, and `compareTimed` reports per-item agreement with the probe and the overload correlation per chapter.
- 67facde: Add `explainer guide plan [--stage plan|script]`: prints the planner guide v0 as markdown, the stage's prompt-safe doctrine rules (code-enforced rules stay out) followed by the story-spine template.
- efc3a16: Promote rule Q-E9 (at least 15 s from a dense beat's end to the next dense beat) from warning to error in `doctrine/rules.yaml` and in `paceRows` (TP-3788, owner decision D2). Calibration measured no false positive on the v4 spike script and none on the pilot (pipeline-explainer). The pilot count used planned lengths, because the pilot has no `words.json`. Q-E9's logic is unchanged.
- 57a7d6f: Adds `spellSpokenNumbers`, which spells a beat's digits as the voice reads them (cardinals, years, percent, ordinals, decimals) and renames every cue to the same word in the spelled text, and the Q-V12 warning row (`spokenDigitsCheck`) that lists beats whose `spoken` still holds a digit (TP-3817 S1).
- e1b4955: Add Q-V13, an L0 lint that fails a beat headline which would wrap past the two lines the headline band shows, with a `Found:` repair hint naming the headline and the budget.
- dc0e445: The daily overview takes its story spine from the audition pick, so a run from gather needs no `--spine`. A pick spine names its structure and each chapter's lead beat, and ledgers facts by the handle a script speaks (`DM-7`, `PR 412`), so Q-E17 can pass on it.
- 64727d6: `explainer run --facts-from gatherDaily` takes `--decisions <file>`, an owner decisions log whose numbered entries stamped inside the UTC day become P1 `decision/<n>` facts (MDT and MST stamps converted, "same time" entries inheriting the stamp before them), and `--lanes <file>`, the lanes rule file. The gather request carries both files' sha256, so editing the host `daily/lanes.yaml` or the log gathers afresh instead of hitting the cache.
- b9e0ed7: The daily gather places each merged PR in one lane from a `daily/lanes.yaml` rule file (branch seat, then repo, then paths), marks it a goal, side quest or other, threads PRs by task, ranks threads, and writes lane, goal, ship and day rollup facts plus a `coverage.json` saying which PRs a lane names and which it counts. A host `daily/lanes.yaml` replaces the doctrine default.
- 2d8a5c4: The daily gather adds a stats round:

  - From `active-work miner cost`: the day's spend, split by account, and cost per merged PR.
  - From `active-work miner cost` and `gh search prs`: a seven-day trend of spend and merges, labelled `MM-DD: number`.
  - From `titan-factory shepherd stats`: slowdowns, meaning owner touches and gate waits for the day, stage medians for the ISO week, and tasks newly owner-gated.

  The spend facts name the price table that priced them, and a note says when that table is older than the current one. A failing CLI costs its facts and leaves a note; the gather still completes. Open tasks carry their priority rank, and each lane's two lowest-ranked open tasks become `next/<task>` facts. Session rows stay in `digest.json` but leave `facts.md`, which keeps one `sessions/rollup` row in their place.

- 837b58a: The daily briefing now reports against goals. A new `goal-walk` structure orders it as bottom line, goals, lanes, ships, side quests, stats, reflection and ask, and `daily-overview` 0.5.0 plays that order fixed at a 180 s target. The script stage's beat plan splits a fixed profile's target by its structure's block shares instead of evenly, so the lanes chapter is asked for more beats than the ask.
- f827988: The daily gather reads each merged PR's branch, body, files and size, gives it an outcome sentence and its packages, marks it `P1` in a new `Priority` column of `facts.md`, and drops the opened row of a PR that also merged that day.
- e79f26c: Gate the daily script on Q-E21 (every merged PR is named or counted under its lane) and Q-E22 (each reflection proposal cites its slowdown), with repair hints, a Coverage prompt section, and an `eval l0 --coverage` flag. Audition spines now name each chapter by its block id, so a later step finds the daily's reflection chapter by name.
- 6c83ecd: The composition page draws list, verdict-card, fact-flash, claim-card, button and outro: ports of the daily spike's ListBeat, TitleBeat and OutroBeat, with each row landing on its reveal. Beat windows no longer share a boundary frame. The doctrine names ListBeat as the component for verdict-card and fact-flash.
- 4dffc20: The composition page draws stat, chart (bar and line), compare and arch-map: ports of the daily spike's StatBeat, BarChartBeat, GraphBeat, CompareBeat and ArchMapBeat with flow.ts, each element landing on its reveal. A chart of another kind (spark, gauge) and an arch-map outside 2 to 5 nodes fail the page by name. The kind sheet draws each chart kind on its own row. The doctrine names ArchMapBeat as the component for arch-map.
- 833e9a4: Add the single-video variety lints (TP-4019), all reported and none a gate. At L0, `varietyScriptCheck` emits warning rows for the stock crib-from hook, connector share (more than 30 % of beats opening on so, but, then, and or now), one cue action across the script, and framing runs when beats author `visual.framing`. At `checks:resolve`, six `variety-*` checks hold the resolved beats to the profile's component share, template share and `minFramings`, plus a run of at most 2 components and 1 framing, and count cast-in-motion beats on a still layer. Each detail names the beats.
- b334239: QA now fails the stage on WCAG 2.2 AA misses: text or chart-mark contrast (and resolve's colour-only series lint), photosensitive flash, and on-screen facts the narration never says. Caption checks stay reported, since captions are optional. A list marker such as `Q1` counts as narrated when the narration gives its place ("first"). The qa stage version moves to x10w so cached qa results are not reused.

### Patch Changes

- 2109052: The `chart` page kind draws the `baseline`, `axisBreak`, `scale` and `legend` slots. Bar and line axes start at the baseline and name it when it is not zero, a broken axis draws a break mark at the origin, a colour scale colours each point by its value (a diverging scale centred on the baseline), and a legend keys each series to its colour. The render stage version moves to m10c5.
- 2eae4ca: Resolve gates on chart integrity. The `chart` and `replot` slots take optional `baseline`, `axisBreak`, `scale` and `legend` fields, and a new `chart-integrity` gate fails bars on a baseline above zero or with a broken axis, a sequential colour scale whose CIELAB lightness is not monotonic or a diverging one not light at its centre, and a legend on six or fewer series, where direct labels fit. The resolve stage version moves to p5c2s2f2s2c.
- 8c57539: A script that passes the script stage no longer dies at resolve on its cue targets. The script stage's template-fill gate now also fails each beat whose cue targets name no single element of the kind the fill draws, a fallback's included. Its row names the beat, the beat spec it chose, why it fell back, the orphaned targets and the elements the drawn kind has, so the script repair fixes it before a paid stage. A sim beat that falls back is left out, since resolve cuts it. At resolve, the emphasis-target gate holds a custom beat's cues to the ids its built layer exposes (listed in `elements` and spelled as a literal in its source), not to template slots, and its row lists every failing cue with its target and reason, plus a hint. A custom-layer build that exposes no element for a cue target is rebuilt once, with a `rebuild` field in its packet naming the missing targets; a rebuild that still misses fails the beat naming them. Stage versions: script x19, rewrite x12, resolve p5c2s2f2s2d.
- d279dae: The daily-overview profile (0.5.2) offers its stats block only `stat` and `chart`, two kinds whose slots derive from a script's labels. It also states the stat label convention: one to four labels, each with its number. `metrics-panel` comes back when TP-4277 draws it. The planner guide for daily-overview is regenerated to match.
- 28e5669: A `bar` chart of up to 12 rows fits its stage box, with or without a legend. Past 9 rows the rows drop from 64 px to 44 px on a 6 px gap (40 px on 4 px with a legend), with a shorter track to match. Before, a 12-row bar chart ran about 197 px past the stage box and failed the page. The render stage version moves to m10c7.
- c48f178: A `line` chart of up to 12 points fits its stage box, with or without a legend. Past 7 points the columns close up to the small gap and the plot drops to 320 px, since the labels wrap to two lines; a legend takes another 120 px from the plot, and its own top margin is gone. Before, a 12-point line chart ran 120 px past the stage box and failed the page. The render stage version moves to m10c6.
- 02a365f: The script stage runs resolve's template fill on its own draft, with no slots pin and no code, and leaves code and companion beats to resolve. Each beat the fill would refuse, such as a list of 7 labels against the slot schema's 5 rows, is a plan fault: the plan retry names it, its hint asks for the rest of the labels to move to a continuation beat in the same chapter, the chapter reader counts it, every L0 repair round answers it as a `template-fill` row, and a new `template-fill` gate fails what is left. A rewrite round reverts a beat whose appended labels make the fill refuse it, as `template-fill`. The script stage version moves to x11 and the rewrite stage version to x6.
- 3db2f10: Classify the cue kinds `wait`, `edge`, `orphan` and `edit` in `CUE_KIND_ROLES`, so `eval pace`, `eval items` and `eval cold` can read a script that uses them (TP-3785).
- ea7dcb9: Add `adjacent-delta` to the writing check: the mean step between neighbouring sentence lengths over the mean length, a rhythm row with a calibrated status per length bucket.
- 5255f18: The arch-map widens its nodes with the path's node count so the row fills and centres in its box, and drops the loop-back space a one-way path never uses. The render stage version is bumped.
- 30a5ae1: The audition's scores now separate candidates (TP-4084). Coverage reads the fact ids each block cites (anchor facts, and coverage items a cited fact evidences by cue), not the spine's `covers` tags. The re-hook check holds a block the profile bands longer than its `reHookS` ceiling to that band. J12 is skipped with a reason, not voided, while a storyboard has fewer than two quotable visuals. `audition.json` records `pick.chapters`, a chapter to profile block map, and `rules.coverage` and `rules.reHook`. Stage version `pp8c`.
- bba5be9: The audition checks a block's own item cap. A structure block may carry `maxItems` (countdown: five); a spine that cites more anchor facts in that block than the cap earns coverage credit for the first `maxItems` only, and the candidate's new `findings` list in `audition.json` and the stage notes report the excess.
- 2f279e2: A chunked chapter's repair round now asks back only the beats its failing rows name, keyed by beat id, and splices them into the chapter in place; the chapter's rules run again on the spliced chapter. A reply naming any other set of beats is rejected and retried once in the same round. A round whose row names the chapter rather than a beat still asks back the whole chapter. Rounds, beats and checks are unchanged, and so is the single-call path.
- 7346ca9: A number shown bare on screen that equals a PR or task id the beat cites is a citation, not a fact the narration must say. qa's narration-facts gate, the Q-D14 L0 row and the rewrite guard's `number-lost` check all read it that way, so a rewrite may take such an id out of the spoken line. A real number (a count, a duration, a percent, or a quantity that happens to equal an id) must still be spoken.
- 0f6e89c: Q-D22 counts each emphasis the fill lights (a later cue on an element already drawn) as motion, ramping up on its word and down after its dwell (TP-4548). claim-card's spec now targets its `claim`, so a cue past the claim's first word passes the emphasis gate and lights it. A one-line target needs no cue of its own, so a cue-less claim-card is still accepted, still split, and the cue-resolution gate does not count it. The Q-D17 and Q-D22 hints offer a cue-less claim-card a claim cue, and the still seed cues a claim only on a word that names it. Script stage x29.
- ed364fc: The `explainer` CLI starts under plain node again. Its script-time still checks read their motion timing from react-ui's import-free tokens and a no-import timing module, so the CLI entry no longer loads react-ui's motion entry, which resolved to raw react-native and crashed at start. Timings and stage versions are unchanged.
- abfd862: Cap the `register:numbers-per-beat` row at a crowded-beat share of 24% instead of zero crowded beats. The row's value is now crowded beats over beats, `detail_beats` still lists the crowded beats, and a script under the register word floor reports the share but never warns.
- 2b00a37: The script stage now rejects a reply whose cue target names a kind outside the cue-kind table, and the schema retry names the kind and the beat. Outside the stage, the item track still throws on such a cue, so L0 fails its pace rows. The L0 repair no longer carries an item-track hint, since no reply that reaches it can hold an unknown kind.
- 27448c9: The daily-overview profile's blocks can carry a `labels` convention, which the script prompt now lists so the host bridge's lane-chip, compare, arch-map and chart views fire. A reported `label-conventions` script check warns, with a repair hint, when a lanes, ships or stats beat's labels miss its view's convention.
- c7d497d: `explainer edit apply` never rewrites an edit whose ledger row is `started`: a plain apply or a second `--start` of the same edit is refused with exit 1, so one save makes one run. `explainer edit check` now runs the template fill (`fillScript`) and the emphasis-target gate on the edited script.
- fd4f37f: The run that `explainer edit apply --start` launches now starts as a transient systemd user unit (`explainer-run-<editId>`) when a user manager is reachable, so a restart of the calling service no longer kills it. Without one, or if `systemd-run` refuses, it is the detached child as before.
- bbe85b1: `eval l0 --format spike` reads a motion-spike script.json through the new `migrateSpike` export. `ScriptSchema` admits the spike's optional `band`, `origin`, `render`, `maps`, `map`, `shared_nodes` and map_state `map`/`old`/`new`, and the two-invariant cap becomes the `Q-W6:invariant-cap` warning.
- 1b96c58: Resolve's custom-layer build check now reads each layer's source and refuses text that enters by an opacity fade (a ramp, a computed value or anything below 1 on an element that renders text). The finding joins the text-rule findings in the layer's one rebuild, and a contrast finding on a fading element repeats the full-colour rule. The custom-layer doctrine states it, and resolve's stage version moves to `p5c2s2f2s2d7`.
- a727713: The layer text check after a custom layer build now reads a bare number equal to a PR or task id in the beat's fact_ids as a citation, as qa's narration-facts does. A layer that shows an id on screen is no longer flagged as unspoken text; a number no cited id matches still is.
- b799b95: Make resolve's custom-layer build check at least as strict as qa: hold off-frame and low-contrast over qa's sweep at every 2 Hz phase on a 10 Hz grid, fail text contrast on any one sample, add qa's content-fill and words-per-frame gates, and refuse a `var(--color-…)` the theme does not define. Each refusal shares the one rebuild with a hint.
- b3acecf: The custom-layer build check now holds a layer to every kind qa's gate can hold, not only low-contrast and off-frame (TP-4606). It reads render-qa's own list, `ERROR_KINDS`, at qa's samples with qa's `classify` and `addLateFill`, so a kind qa gates can no longer pass the build unchecked. Content overflow, overlaps, orphaned wraps and late-fill now join the one rebuild, each with a fix. The custom-layer doctrine warns against fixed-height panels around text that can wrap. resolve moves to `p5c2s2f2s2d11`.
- cfbb963: The custom-layer build check now also reads qa's held kinds over a 10 Hz sweep of the beat, so a pulse caught at its peak on two of qa's samples is refused before render (TP-4617). An absolute tint over a panel's text and chip had passed the check and was then held by qa as occluded and box-overlap. qa's samples land wherever the real voice puts the cue words, so a cue moment and a sweep tick can fall a tenth of a second apart. A replay corpus of synthetic layers, one per pattern qa has refused, now requires the check to flag the kinds qa held. The custom-layer doctrine forbids absolute overlays over text or chips: pulse with a border, an inset box-shadow or the element's own background. Resolve moves to `p5c2s2f2s2d14`.
- 1653dd0: The settled-speech excusal now reaches custom layers in qa, Q-D22 and the build check alike (owner decision vc-6, TP-4611). A layer counts as settled from its last cue, under the same 6 s and silence bounds, and a layer still before its last cue keeps to 3 s. The custom-layer doctrine says so, and the static-window hint gives the new limits. qa moves to `x11f`, script to `x38`, rewrite to `x20`, eval to `x21` and resolve to `p5c2s2f2s2d13`.
- 3b88389: The custom-layer build check now refuses a cue word that does not change the picture (TP-4596). Q-D22 counts every cue of a custom layer as a picture change, so a cue that draws nothing, such as an outline the element's own clip-path cuts away, leaves a still stretch the script never planned, and qa's static-window fails it at render. The check compares the frame just before each cue word with frames five times a second over the second after it, up to the next cue word, on qa's 320x180 grey frame and static level, and a `still-cue` row gets the layer's one rebuild. The builder doctrine now says a cue on an element already shown takes a highlight or pulse at full colour inside its own box. `QaPage` gains `frame(t)`. resolve moves to `p5c2s2f2s2d10`.
- ffa2268: Custom layers now pass qa's text rules before they are stored (TP-4418). The page draws a custom layer in the stage box between empty chrome bands, and raises any of its text under the 40 px type floor to the floor. After each layer build, a $0 Chromium check renders the layer at its reveal points and applies qa's `small-text` and `under-chrome` rules and a `bad-text` rule (visible `NaN`, `undefined`, `null`, `[object`). A miss rebuilds the layer once with a hint naming each element and rule; a rebuild that still misses fails resolve with a row per beat, element and rule. The builder doctrine now states that `useBeatTime()` returns an object; reading it as a number was what drew `NaN`. The claude-print worker version (`c3`) and the resolve stage version change, so stored layers rebuild.
- 8d2e039: The custom-layer build check now runs qa's beat-local timing gates on each layer (TP-4611): static-window, picture-change, reading-hold and G9, from qa's own functions, over the layer's frames at ten a second. It plays the beat at its speech band's rate and truing's length, because tts runs after resolve and the plan's seconds misread the stretch after a beat's last cue. A finding joins the one rebuild and names the stretch. As in qa, a custom layer gets no settled-speech allowance. The custom-layer doctrine says so, which re-keys cached layer builds so they meet the new check. resolve moves to `p5c2s2f2s2d12`.
- 0e77463: A daily says no pull request, task or script id aloud. The script prompt and planner guide name a change by what it did and leave the id to the screen; the new Q-V15 L0 row fails a spoken id in digits or in words; the rewrite guard lets an id leave the line (no `new-term`, `entity` or `terms` refusal for it) but refuses one it cuts short or adds (`id-changed`), and still refuses a lost real number or term. The ledger stamp reads a handle shown on screen as well as one spoken.
- e46133a: Mine blobless clones: the removal scan passes `--no-renames`, so it no longer needs blobs the clone lacks or depends on the clone's `diff.renames`.
- cf7b463: The rewrite guard rejects a vague quantifier ("some", "many", "several") that takes the place of a number moved off the spoken line.
- 60c0641: The craft doctrine gains an `owner-feedback` source: `doctrine/craft/owner-feedback.yaml` carries the owner's six script rules as planner text and Q-rule checks.
- a764145: Read a number said in pairs ("five thirty-one", "twenty-three thirty-nine") as one value as well as its parts, in the Q-E20 claims lint and in qa's narration-facts check.
- a92f0dc: Q-D15, Q-D20 and Q-D21 now fail and name the beats the template fill refuses, instead of passing a script they could not read.
- f7e9df0: The render's pre-capture QA gate now skips late-fill on beats the timeline hints as a lead line, as the qa stage does, and a continuation hint names its lead by storyboard id.
- f39fa46: Resolve a HOW beat's code proof that carries no excerpt (TP-4093). A new `code-proof` resolver row sends `{HOW, code-proof, items or statement}` to the `proof` beat, voiced at the code band, where the resolver used to refuse it with `E-RESOLVE-NO-ROW`. The resolve stage's doctrine hash now covers the resolver rows, so a table edit re-keys the stage instead of reusing a resolve chosen by the old table.
- b6d3b8a: The rewrite pass now takes every spoken PR, task or script id out of a line, even after the register bands are met. The plan directs each beat that says an id, whether or not a register row fails. A chapter that only cuts ids is kept as long as it moves no further from band. Rounds keep running while Q-V15 still finds an id. The ids line in the prompt asks the model to say what the change did in the id's place, so the line keeps its length.
- 8f9d263: Store the rejected candidate in the rewrite report. Each `rejected` entry that the guard turned down now carries `candidate: { spoken, labels_added }`, the text the model proposed (spelled for the voice), so a rejection rule such as `number-invented` can be diagnosed from the report. A `missing` entry has no candidate.
- e58be6a: Re-plan sentence shape in rewrite round 2 for beats whose own sentence mean is still under the floor, so a beat the guard rejected in round 1 is offered a shape directive again.
- 8c24d10: Runtime defaults by audience (TP-4354). A type profile's `audience` carries `kind: public | assigned`, `assigned` when unset. A profile with no `runtime` of its own takes its audience's band: a public video runs 120-360 s (target 240 s) and splits past 360 s, an assigned one keeps 600 s within 480-720. An explicit band still wins, so the daily overview keeps 180 s within 120-240. The repo tour now takes the assigned band instead of repeating it, and the repo argument is marked public. When a plan runs past its profile's split line, the script stage's runtime gate names the episodes to split it into at chapter breaks, and names any chapter too long for one episode as the one to split by section, rather than leaving the plan to be trimmed. The script stage version moves to x18.
- 2b43343: The rewrite guard no longer calls a "one" invented when the original held a pronoun "one", and it reads "the other N" like "N more". An "N more" count may also equal the carried items summed over every list in the beat.
- f211884: The rewrite guard's number reader reads "a" or "an" as one only before hundred, thousand, million or billion, so "a five-hour ceiling" is 5. Two numbers side by side read as a year only when both are ten or more, and a run that will not compose splits into its parts, so "one two" is 1 and 2. A unit tag after digits is dropped ("5 s" is 5, "5k" is 5000). The speller reads a dash between two numbers as "to", so "30–35%" is spoken "thirty to thirty-five percent".
- 5bea14e: `enrichStructure` now indexes only the files the review read when it has to index a clone from scratch. The file list comes from the file nodes of the review's own `graph.db` (`reviewScopeFiles`), and `scopedSource` keeps vendored trees out of both the parse and the type checker while file ids stay rooted at the clone, so a clone with thousands of vendored files no longer exhausts memory. With no review index to take a file list from, the whole clone is indexed and `W-INDEX-SCOPE` says so (TP-4089).
- 09fcbda: Script stage (TP-4095): a model reply whose only schema faults are extra keys ("cues", "chips" on a beat) now keeps its script with those keys dropped and a reported `script-unknown-keys` check, instead of failing after the retry. The repair prompt says what Q-F1, Q-F3, Q-F4, Q-F5, Q-F16 and Q-V10 found (the misplaced thesis ref, the unvoiced mechanism words, the pivot form, the overused connective, the first identifier spoken, the undeclared heteronyms). L0 fixes: Q-W5 accepts a contracted "you'll" in the promise, and Q-F16 and Q-F9 read a `[w](/phonemes/)` override as its word, not as an identifier.
- f11f840: `render:smoke` passes a stored run's custom-layers artifact to the render, so a run with custom layers can be smoke-rendered.
- 51db367: Spell spoken numbers before the rewrite pass vets them. The input script is spelled once before round 1 and each candidate beat is spelled before the guard, so the sentence cap, the speech-vet and L0 judge the final words. Before, a beat could pass the guard and then fail Q-V9 once its numbers were spelled at the end. The final spelling stays as a safety net.
- cbf58fe: Template beats fit their text to the stage box: every beat-scale token shrinks with `--beat-fit` down to the 40 px type floor, and a stat card holds its settled figure's width. Content still past the box at the floor is a row naming the beat, the element, the px and a shorten hint, and render's pre-capture stage-fit scan reports every such row in one `StageOverflow` instead of stopping at the first page error. Render stage version `m10c8` to `m10c9`.
- 4ba7854: Seed Q-D22's still stretches with naming-only cues before the script repair (TP-4548): a reveal cue moves to the first word of its sentence naming its element, an uncued element gets a cue on its spoken value, a still stretch gets a cue on a word naming an element already shown, and a cue-less claim-card is held while the held band has room. The seed starts the repair and is never its answer. Q-D22's hint now quotes the words spoken in each stretch and the beat's on-screen texts. Script stage x28.
- 53780f4: The script L0 gains Q-D22, qa's static-window at script time: no planned still run of a beat may pass the profile's `pacing.staticMaxS`. The picture moves on each reveal resolve's fill draws, on its word, for its kind's own entrance, count-up or fade (`drawn-motion.ts`, pinned to the templates' constants); a cue no element lands on closes no stretch, and a custom layer's cues all count. A beat ends at its trued duration, the settle included, and, as in static-window, the reading hold of each drawn text the voice does not wholly say is not still time. Held beats are exempt. Its repair hint names each run, its seconds and the cue that opens it, and the split hint names the rule. The script, rewrite and eval stage versions move to `x27`, `x14` and `x14`.
- 9790933: Refuse a sim beat whose param or swept value lies outside the doctrine min/max before the model runs, as E-SIM-NO-RUN naming the param, value and bound.
- f7b9e60: The tts stage voices `doctrine/lexicon.json` (`lexicon.v1`): each entry's `phonemes.misaki` reaches Kokoro through speech-g2p's `words`, and a hash of those words joins the engine version, so a phoneme edit re-voices every take. An unknown word still fails before the model loads. The first entry, `ffmpeg`, is a placeholder reading.
- 679eb22: The qa speech-rate report now leaves out a beat with no word timings instead of counting it as 0 words, so a words.json with no word arrays gives `overallWpm: null` and the summary "speech rate: not measured (no beat has word timings)" rather than "0 wpm OUTSIDE". Tests also pin `speechRate` as the first qa.json key after `schema` and the speech-rate line as the first stage note.
- b3e25bb: Pin the visual router from the published react-ui subpath and fail a test when the pin drifts from the installed package.
- 60ae40c: Pin the writing check with a synthetic clean script, ten seeded edits and a golden of expected row values, so a matcher or table change that stops a row seeing its tell fails a test.
- 0dfc178: `eval writing` prints a row's real percentile among held-out human windows, with its n under 20 windows, in place of a band-edge bound or a flag rate. `eval writing-calibrate` writes the quantile curves to `doctrine/writing-check.json`, re-baselined with the stored dailies counted as one input.
- 002f3c5: The script stage declares one heteronym reading itself: a "minute" or "minutes" that a numeral (digits or a spelled number word) directly counts becomes `[minute(s)](=time)`, so Q-V10 no longer stops a run on "eighteen point eight three minutes". Every other heteronym stays bare and fails Q-V10, and the L0 repair declares it: the Q-V10 repair hint names each undeclared word, its beat, its place in the line (numbers counted as words) and the declarations its readings allow, and asks for the reading the sentence means. The l0 gate detail names each undeclared word and its place too. A declared line now times, counts and captions as its plain words: the tts stage realigns the words a listener hears, so words.json and captions.vtt carry no `[w](=reading)` markup, and a cue may name a declared word; a beat opening on a declared word lands its uncued reveals on that word. The rewrite stage re-applies the counted-minute rule to each parsed reply. Script stage version x16, rewrite x10, tts p6c.
- 3fd3a4f: A four-digit id after PR, pull request, ticket, issue, `#` or `TP-` is spelled as digit pairs ("PR twenty-three twenty-four", "TP forty-one oh three"), not as a cardinal; the style is the one `ID_STYLE` constant in `spoken-numbers.ts` (TP-4115). The rewrite stage's `no-new-l0-error` gate now compares the rewrite with the spelled draft (`spellScript`, now exported from `rewrite-pass.ts`), so spelling alone no longer reads as a new Q-V9 failure.
- ce004a0: The L1 item rubric tells the odd-one-out and kind-honest judges that an item the narration explicitly sets apart (a default that applies when nothing is chosen, "not X", "until", "except", an item that "goes" or "is removed") is the beat working as intended, not the odd one. The judge picks an item only if the beat presents it as parallel to the others and it is not. The rubric sha, and so the `L1-items` eval_version, changes.
- 51f4210: The script repair keeps a reply that fails the same rows over fewer beats, and refuses one that adds a failing row. A seeded repair runs up to four rounds instead of two, and the script stage version moves to x26.
- 2fa35bc: Q-F1 now reports the measure it failed on. When the link rate passes and one connective opens too many linked beats, the row's value is that connective's share against the 40 % cap, not a link rate of 1 against 0.7, and the row names the beats the connective opens. The Q-F1 repair hint says which half failed and gives both values, the connective tally, and the connector_in to change on each beat past the cap. It asks for a connective that keeps the same logical link, and never for dropping the link. Every repair hint now names the beats its row names: a hint that re-reads the script and names none of them gets the row's beats appended. map:hand-framing gets a hint of its own. Script stage version x17, rewrite x11, eval x11.
- 459f479: Custom layers time their cues from the spoken words (TP-4469). The builder doctrine requires `useCue(<cue word>)` for every cue target and no literal cue seconds. Resolve's $0 layer build check now refuses three more things, each with one rebuild and a hint naming the cue or the text: a cue word the layer never reads through `useCue`, a number or headline name on the settled frame that the narration never says (qa's narration-facts rule), and a text that shares 5 or more words in a row with the narration (qa's G10). The resolve stage version moves to p5c2s2f2s2d5.
- f33a768: Resolve's $0 layer build check now holds custom-layer text to qa's low-contrast rule (TP-4525). A layer whose text sits under the ratio its size needs gets one rebuild, told the text, its colour on its ground, the ratio and the fix: the fill's on- text token, such as `var(--color-on-brand-primary)` on `var(--color-brand-primary-solid)`, or a darker fill. The builder doctrine says the same. render-qa's `low-contrast` finding now carries the `need` it was held to and the text and ground colours as drawn (`fg`, `bg`). The resolve stage version moves to p5c2s2f2s2d6.
- c690e34: The script stage's `word-budget` gate now counts the words the voice reads: numbers are spelled before the draft is budgeted, as rewrite and resolve read them. A rewrite round reverts a beat whose rewrite takes it, or by growing it its profile block, over a word cap, and reports it as reverted with row `word-budget`. The rewrite stage gains a `word-budget` gate. The script stage version moves to x9 and rewrite to x5.
- 0bbafef: The pace item track no longer throws `unknown cue kind` on two kinds of cue. A `step-markers` cue now counts as an attribute: it marks recipe steps already on screen. On a beat that names a beat spec (`visual.beat`), each cue target is an emphasis element id rather than `kind:label`, and those cues also count as attributes. The script-stage pace gate now reaches a verdict on drafts that carry either.
- 2601b26: Qa reports a photosensitive flash check (WCAG 2.3.1). The stage decodes the MP4 at 160x90 and counts general flashes (opposing relative-luminance swings of 0.10 or more, darker state below 0.80) and red flashes (swings to or from a saturated red) over the title-safe area, per trailing second, covering at least the small-area threshold. More than three a second fails the `photosensitive-flash` check, reported until `FLASH_GATE` in `gate-profile.ts` is flipped. qa.json gains `flash`; the qa stage version moves to x10k.
- 222c0a5: Plan long sentences at 24 words or fewer under `rewrite --speech-vet`, leaving 32 as the guard's tolerance only.
- 797b0fc: The qa stage checks the render's caption track against words.json and reports five checks without gating on them: `captions-complete` (the VTT exists, has the WEBVTT header and has cues for narrated words), `captions-words` (cue words equal words.json's, ignoring case and punctuation), `captions-lines` (at most 2 lines of 42 characters), `captions-cps` (at most 20 characters a second) and `captions-onset` (each cue starts within 0.3 s of its first word). `CAPTIONS_GATE` in `qa/gate-profile.ts` turns all five into gates. qa reads `vtt` as an optional input; the qa stage version moves to x10i.
- 6124691: The qa stage never seeks a page's virtual clock backwards: each sampled moment is inspected and probed in one forward walk, and a seek that would go back fails naming the pass and both times. Stage version `x10x`.
- a76fd95: The qa stage's static-window gate now starts a reading hold when the text appeared, not at the first probe sample that shows it. That moment is the earliest cue of the text's beat between the last sample without the text and the first one with it. With no cue in that gap, it is the first frame there that moves after a still one. With neither, it stays the first sample. On the 2 Hz sweep, the old start could excuse up to half a second of still picture after the hold, so a still run over `pacing.staticMaxS` could pass. The qa stage version moves to x11c.
- 002c18a: The qa stage reports two temporal-contiguity timing checks in qa.json's timing gates, without gating on them: `early-reveal` (no text element holding a cue's word shows more than one sentence before that word is said) and `hold-through-reference` (a text element stays on screen until half a second past the last word of its beat's narration that names it). The qa stage version moves to x10h.
- 4826621: qa no longer fails a video on scaffolding. The chapter counter is decor, PR and task ids are citations, "nothing" or "none" is heard as a shown 0, and a figure counting up in place is judged on, and read for, the value it settles on. words-per-frame skips the series chrome classes.
- 7449975: The qa stage judges sibling count-up figures that share an element class (the stat beat's four figures) by the value each settles on, and reads each as one reading span. They are keyed by element plus place, so a mid-count value is no longer a narration-facts or reading-hold finding. The qa stage version is bumped.
- 05a98ed: The qa stage reads a number that never changes as plain text, not a counting figure, so one that moves into place as it enters (the arch-map step numbers on their fadeUp) stays one reading span instead of being cut in two by its place. A count-up figure is still keyed by element and place. The qa stage version is bumped.
- e65fcb8: The qa stage gates on three on-screen word checks instead of reporting them: G9 (a headline holds at most 10 words, a label at most 3, as the `headline-label-words` check), G10 (no display text repeats a run of 5 or more of its beat's narration words, as `narration-shared-run`) and a new `words-per-frame` gate (at most 20 prose words on screen together at any sampled moment; the moments of `code-walk`, `docs-vs-code` and `fix` beats are not counted, since a code line's probed text sits in highlight spans the probe cannot tell from prose). A failing one fails qa.json's `pass` and the stage. The qa stage version moves to x10g.
- cf63603: The `register:not-x-tails` row also counts "Y, never X" and "Y, no X" tails, the same device with another negator. Its band stays at one a script. The script stage version moves to x14, rewrite to x9 and eval to x9.
- 6573c90: Render no longer template-fills a beat that resolve made custom. It shares `isCustomRow` with resolve's template-fill gate, holds the beat on the board by spec type with no slots, and draws its built custom layer. A custom beat with no built layer fails the stage naming the beat, instead of falling back to a list or a template-fill refusal.
- ef53508: A render refused by its in-process qa now keeps `qa.json` as the `qa-report` artifact of the failed render record. The failure note lists each held row (kind, beat, first ts, element) and names the artifact's sha, instead of pointing at a scratch directory that is already deleted.
- 588a996: `off-frame` findings now carry `parked: true` when the painted rect has no area on the frame, and `classify` drops a parked finding when the element paints on frame at a later sample of its beat, so a card waiting for its cue is no longer a held error. A card that never enters during its beat stays off-frame, and a card partly past an edge is judged as before. The explainer's render and qa stage versions are bumped.
- 7e29aad: Render runs the qa stage's report core and gate rows on its encoded MP4 and refuses what the qa stage would fail, keeping qa.json on the failed record; the pre-capture gate now samples the 2 Hz sweep too (TP-4536).
- 94a86fc: Add the repo-explainer S2 tagger. `tagFacts` batches facts, plants one seeded evidence control per batch, runs each batch as a memoized `mapItems` item on the haiku or sonnet arm, re-runs a batch that fails its control once and then drops it. Tags carry the decision 326 tour roles, and the prompt names the viewer from the type profile's audience pack.
- dc7576e: The register rewrite no longer directs the collapse of a list of three that holds more than one cue word: the guard refuses any line that stops speaking a cue, so that directive could only buy a `cue-lost` refusal. A list with a single cued item still collapses, and its directive now names the cue word as the item to keep in the line. A number range such as "thirty to thirty-five percent" is listed as one number in the numbers directive, and a new `range-split` guard rule refuses a rewrite that keeps one end of a range and drops the other. The rewrite stage is re-keyed through `stage-bumps/TP-3881.json`.
- ae02cf5: The register rewrite's numbers directive no longer offers a number that the screen cues on for cutting: the guard refuses a line that stops speaking a cue, so that directive could only buy a `cue-lost` refusal. A range counts as one number. The rewrite stage is re-keyed through `stage-bumps/TP-4686.json`.
- 04f1483: The rewrite guard judges what a line actually said: a cited task or pull request stays named by its number in any spelling, a term the original never said cannot be lost, a pasted fact id is refused, a respelled number no longer counts as dropped content terms, and "the second one" counts no number. The prompt's "Terms to keep" shows them as spoken.
- 190bd66: The register rewrite no longer moves a number it stops saying onto a label. Its number-lost guard now holds a rewrite to what qa's narration-facts gate checks: a number the beat's assertion, labels or chips show must stay spoken, and an appended label may not show a number the new line does not say. A number the screen does not show may be cut from the line, clause and all. The guard reads the beat's own fields through Q-D14's `unspokenFacts`, so the two cannot drift apart. The prompt and guide now say to cut such numbers instead of labelling them, and the label-bare rule and the cue renames onto label nouns are gone with the move they served. With that conflict gone, Q-D14 to Q-D19 run on every video type, not only daily-overview; Q-D20 to Q-D22 stay daily-only. Stage versions: script x40, rewrite x22, eval x23.
- 3a6a9fa: The rewrite now directs each beat that speaks a stock phrase whenever the phrases row fails and the status table makes it a gate or a warning at the script's length, not only beats directed for another row. A chapter that only cuts stock phrases counts as closer to band, so it is kept.
- 8db8e15: Round 2 of the rewrite pass tells the model, in plain words, why round 1 refused each beat it directs again (TP-3817 S20).
- 47ac030: Split a rewritten sentence that runs past the sentence cap at a clause joint before the beat guard runs, so the beat is kept rather than refused for `sentence-cap`.
- 774d619: Reject a beat rewrite that adds a colon reveal, "Y, not X" tail, semicolon or "let's" its original lacked (`device-added`), and export `deviceSpans` from the register lint.
- b47965a: Accept a beat rewrite that collapses a list of three into labels: list items are carried by content terms, the list's count (or "N more") may be said, a pronoun "one" is no number, short beats get a 6-word length floor, and a collapse that keeps no item and nothing its sentence said is rejected (`list-emptied`). The triad directive and the rewrite guide now ask for every item in `labels_added`.
- 84e7ef1: The script stage converges further at $0. Q-D7 reads a closed list of irregular simple-past forms as a finite verb when the tagger misreads one. A cue whose target names no element the fill draws is dropped by code before the plan check and on each repair reply, when the drop adds no failing row. After the last repair round, a chapter of a reply the rounds did not keep is spliced into the kept reply when it makes progress. Script stage x32 -> x33, eval x15 -> x16.
- fc37feb: The script stage now checks the rows qa would later fail on content, so the script repair fixes them before a paid render. Eight new L0 error rows, each with a repair hint that names the beat and the item: Q-D14, every number the assertion, a label or a chip shows is spoken in the beat (qa's narration-facts, through its own `unspokenFacts`, so a chart is held only to its largest bar); Q-D15, at most 20 words in a template beat's fullest frame, counted as qa counts them off the kind resolve's fill draws (custom-layer beats are not predicted); Q-D16, no label or chip repeats 5 spoken words in a row (qa's G10); Q-D17, no planned stretch without a cue runs past `pacing.pictureChangeFailS`, timed on word positions at the beat type's voiced band rate; Q-D18, the held-beat count (`heldS` or the held band) sits within `pacing.held`; Q-D19, a fill floor: every body beat speaks at least 80 % of its word cap, so the runtime stays near target once truing ends a beat after its last word; Q-D20, no heading the drawn kind shows holds more than 10 words and no label more than 3 (qa's G9, an outro or button line included); Q-D21, every template beat's picture moves within 0.2 s of its cut (qa's G7: a headline-free kind with no source chip waits for its cue). The rows apply to daily-overview first; the other types are listed in `except_profiles` until the register rewrite stops moving numbers it no longer says onto labels. Stage versions: script x20, rewrite x13, eval x12.
- 090e8fe: Excuse a settled frame under speech in qa's static-window and the script's Q-D22. A still run after a beat's last reveal, with every element it draws already shown, may run up to `SETTLED_SPEECH_MAX_S` (6 s) while the narration speaks over it; the part of the run the voice is silent over still keeps to `pacing.staticMaxS`, a frame still waiting on an element still fails at 3 s, and a custom layer never settles. Both gates share the constant and the rule from `settled-speech.ts`, and Q-D22's doctrine and repair hints name the 6 s allowance. The script stage version moves to x35, rewrite to x17, eval to x18 (their cached L0 rows read Q-D22) and qa to x11e.
- 97758ca: The split-start repair hint keeps each piece's fact_ids and slow/ fact and forbids a chip or label number the piece does not speak; the script stage version moves to x24.
- d2fe095: The split-start repair hint builds its chip and claim clauses from one table of the L0 rules a split piece must pass, asking for a chip in other words than the spoken line; the script stage version moves to x25.
- 88511d3: A stage's version is no longer hand-picked. Each stage keeps a frozen base value (its value before this change, so stored runs keep their keys), and a change that re-keys a stage adds a `stage-bumps/<id>.json` file naming the stages; the version appends a hash of those bump ids. Parallel pull requests that bump the same stage add two files and never collide. `pnpm stage-version:check`, run in CI by `index-version:check`, refuses an edited base value and a deleted, renamed or re-staged bump. Stage versions are unchanged.
- 305dca1: A stat tile keeps a flush currency sign or version `v` with its number: "$1261" and "$13.41" draw as a whole, "v1" stays "v1" from its first frame, and a figure keeps all its decimals. A row of three or four tiles now shrinks to stay inside the template's side margins instead of running to the frame edge. The resolve, render and qa stage versions are bumped.
- b883d31: The still seed now holds any still cue-less beat (a button, an outro, or a claim-card with no cue) while the held band has room, and the script stage applies that hold to each repair reply too, so a reply that shortens a button's label no longer leaves it still. The Q-D20 hint for an unheld button or outro names the hold, built from the split hint's rule table; once the held band is full, it and the Q-D22 hint lead with a label the voice does not read word for word instead. A repair reply that ties its base on rows and beats under other rules is now the next round's base. The script stage version moves to x31.
- 4a80736: The Q-D22 repair hint leads a still button or cue-less claim-card with a move that adds no words, and names the Q-D20 and Q-D15 caps on every move that adds text, from the split hint's rule table. Each repair round now asks from the best reply so far, relinted, so its hint names that reply's own rows. The script stage version moves to x30.
- 933fdd5: Include the planted control's expected role in the tagger batch key (TP-5110), so changing only `expect` re-tags instead of replaying a stale memoised batch.
- 119edb4: Add the cue kinds cmd, out and event to CUE_KIND_ROLES, so a script with a typed terminal command, its output lines or a dated timeline event passes the pace layer's cue-kind classifier without stand-in kinds. A draft script whose run, detail or note cue carries a shell command, test or exit output, or a dated event is now rejected, and the retry names the kind to use (TP-4035).
- 61936c0: Profile checks fail a profile whose voice speech-tts Kokoro cannot synthesize (`unknown-voice`). pr-overview moves from bf*emma to af_sarah and daily-overview from bm_george to am_fenrir, since speech-g2p has no British English phonemes for the bf*/bm\_ voices.
- b9df82e: The daily gather now writes a `lane/<id>/rollup` for a lane that merged nothing in the window, with its goals and next tasks, and lists it in `coverage.json`. The `stat/cost-per-pr` fact carries the same price-table caveat as `stat/spend`.
- d4ad311: Use the shared narrowing helpers from `@titan-design/rpc-protocol/narrow` in place of local copies. Behaviour is unchanged.
- ee5e742: render-qa's `low-contrast` rule scores text against its composited ground: translucent background colours up the
  ancestor walk are blended down to the first opaque paint, and a linear or radial gradient under the text is sampled
  under the run's box, the worst sample scored. Text over paint the walk cannot model (a background image, a filter, a
  blend mode, a backdrop filter) is a new non-gating `contrast-unmeasured` finding with a `reason`, never a ratio
  against the page background. explainer's qa contrast report lists those runs as `text.unmeasured`, and the
  `text-contrast` check names them apart from its pass or fail.
- 4fb658d: The tagger's batch key now hashes the rendered prompt and the chosen control, so an edited excerpt re-tags instead of replaying a stale answer. `TagFactsResult.missing` lists fact ids a schema-valid reply left untagged.
- 5ed9fde: Source no longer imports carried paths: the A17 report check and single-mode list moved from `test-support/a17/` to `src/a17/`, and the baked page reads `composition/data/baked.timeline.json` instead of a fixture. Structure rule R60 fails when a non-test source file imports a path in `.github/fix-proof.json` tests or carry globs.
- 24598f5: Wire the seated-invariant (Q-E11), finding-route (Q-E12), reuse (Q-E13) and explain-route (Q-E14) checks into the pace rows, the rule registry and `explainer eval pace`.
- 08980a7: Add the L1 item judge (`runItems`, `explainer eval items`, rubric `rubrics/l1-items.md`, eval id `L1-items`): explained, seated and odd-one-out questions read only off the explain, seat and list routes, verbatim-quote voiding, and a name-only canary beat per chapter call.
- 7201a60: `spine/v1`: `parseSpine` reads a story spine's journey, architecture, constraints, item-ledger and chapter tables. `ledgerCheck` implements Q-E16 (a list holds one declared kind) and Q-E17 (every new item is ledgered and defined before its first use, in script order). `runL0` takes the spine as its fifth argument.
- 067557f: Make the L1 item judge spine-aware (`ItemsInput.spine`, `explainer eval items --spine`, rubric `rubrics/l1-items-spine.md`, `kindRoutes`, `spineSeats`): a list beat whose items the spine ledger all declares is asked whether each item is the kind declared (`kind-honest`) in place of the blind odd one out, an invariant seat is asked about the §4 part that keeps it, and a seat with no matching §3 invariant or §4 part fails with no model call. Runs without a spine ask and version exactly as before.
- 751281e: Trace the owner's six script rules FB1-FB6 in the Q-rule registry: new pending rules Q-E15 to Q-E18, FB links on Q-E6, Q-E7, Q-E9, Q-E11 and Q-E14, and a pending owner may now be a TP task.
- 0251d69: The rewrite guard no longer rejects an entity that moved into an appended label (matched as a whole word, so "F1" is not carried by "F12"), and no longer applies the sentence cap to a sentence that appears verbatim in the original beat. A sentence with one word changed is still capped.
- 8a1ae15: A chapter the rewrite pass reverts now keeps the candidates the guard had accepted for its beats in the round report, so a later replay can see what the per-chapter keep/revert threw away. The `explainer rewrite` summary line lists each round's chapter verdicts with their `why` and `rows`.
- 42b323d: Draft and repair long scripts one chapter per call: a spine with more than 8 chapters or 40 ledger beats gets a draft call per chapter with the shared context and what is written so far, repairs on the `scope: chapter` rules per chapter, then one whole-video repair round on the joined script. Rules in `rules.yaml` may now declare `scope: chapter`; the run report notes each chapter's calls and dollars.
- 1cf1908: The script stage plans one-idea beats. Its prompt asks each chapter for ceil(chapterS / 20) beats or more, each within Q-F8's 6-20 s, with continuation beats after the chapter's lead beat. A new `beat-length` gate, also part of the plan retry's faults, names each beat out of that band and the split its chapter needs. Q-F8's bounds come from one export (`BEAT_SECONDS`, `MAX_BEAT_NEW_NAMES`). A narrative structure may now declare `stakeFunctions`, the beat functions Q-W1 accepts as voicing the stake. `scqa` declares VERDICT and STAKE, because its bottom line comes first. Every other structure keeps STAKE only, and the named-role and number checks are unchanged.
- 47fff69: The script stage's L0 repair now gets edits it can act on. The Q-F1 hint names the beats an overused connective opens, and the `connector_in` to set on each beat past the 40 % cap, because the check reads `connector_in` before the spoken words. A Q-E17 hint for an unledgered map pin names the pin's anchor and says to set its text to a ledger handle or remove the pin. Words the voice has no phonemes for now join the repair rounds as an `unknown-words` row, with a split suggestion where g2p reads both halves (for example "shelfscan" becomes "shelf scan"). The `unknown-words` gate still runs after the rounds, and nothing is added to the lexicon.
- 47fff69: Every error-severity L0 rule the script stage can fail now has a repair hint of its own, and a coverage test fails on any rule that lacks one. The Q-W1 hint names the early VERDICT or STAKE beats and says to put "you" (or the stake's who) and the stake's number in one sentence of the first. The new hints cover Q-W1 to Q-W10, Q-F2, Q-F7 to Q-F13, Q-V1 to Q-V9, Q-E1 to Q-E4, Q-E7, Q-E9, Q-E11, Q-E15, Q-E16 and Q-E18. Each one names the failing beats, chapters or sentences, and the edit to make.
- 2798aa2: Scope L0 rules by narrative structure: a rule in `rules.yaml` may name `structures`, and `runL0` drops its rows for a script of another structure. Q-W8, Q-F3, Q-F4, Q-F5 and Q-E15 now apply to design-journey scripts (and to legacy scripts that name none).
- 09f3a7f: The script stage now stamps `new_terms` on the first beat that speaks each spine-ledger handle, when the ledger defines the item in that beat's chapter and no beat of that chapter declares it. A stamp is kept only when the stage's own L0 lint then fails no error row, on any beat, that the script did not already fail, so a stamp never trips Q-E4, Q-F8, Q-W2, the pace counts or any other rule that reads `new_terms`. Each stamp is reported as a non-gating `ledger-stamp` check. The Q-E17 repair hint now names each ledger-unlisted item (a pin, reveal or card), its beat and the ledger handles that chapter may use, and names an item shown before the chapter that defines it.
- 054c956: The script stage now gates the draft on `word-budget`, the same per-beat and per-block caps resolve enforces (both call `scriptBudgets`), and on `runtime`, the summed plannedS against the profile's [minS, maxS] or one of its cuts' bands. The script prompt names each lead beat's words-per-second cap and the profile's target runtime. A parsed draft that fails either makes one retry whose hint names each beat as words/cap with the seconds its words need, and the planned total against the profile; the retry is kept only when it fails fewer.
- f2c9b83: Q-F12 (voiced simplifications and limits) no longer gates a `daily-overview` script: the daily briefing reports a day and has no simplified model. Every other type is still held to it, including a paper-summary, pr-overview or repo-argument script that picks `scqa`. L0 rules can now name `except_profiles`, so a structure or type added later stays gated by default.
- a28b0ab: The chunked script path sends its shared sections as one cached system prompt and gives each chapter call only the facts placed in that chapter, so later chapter calls read the prefix from the prompt cache. Stage notes and the run report show cache tokens read and written.
- f9e6579: The export stage now lands a script's reflection chapter in the self-improvement loop. `explainer run --reflection deposit` writes `reflection.md` beside the export and files one owner-queue deposit, keyed by script id and script sha so a re-run files nothing twice; `--reflection retro-file` writes a dated retro file instead, and the default `off` writes nothing. `--asker` names the seat that asks.
- 8098f39: The script stage repairs out-of-enum values in a script or chapter reply. An optional field or an item of an optional list whose only fault is a bad enum value (such as a chip's `kind`) is dropped, with a stage note naming the path. Any other bad enum value goes to the schema retry, whose prompt names the path, the bad value and the values the schema allows. A required field is never dropped.
- aa2fa49: `eval calibrate queue` shortens a long case slug to a console-valid section id (a readable prefix plus a short hash of the case), and the calibration key accepts round-1 entries that have no `configId` or `run`.
- 551a79c: Add `render:smoke`, which renders a stored run's voiced inputs in process twice at 16 workers. It passes only with 0 held QA errors and byte-identical MP4s. Add `page:pairs`, the bridged-vs-in-process pair sheet: each beat's settled frame from both MP4s, tiled left and right, with an SSIM per pair and the R5 known differences marked.
- 699968b: The built CLI finds the composition page sources (TP-4302). `compositionPage` used to look for them two levels above its own module, which is right for `src/render/` but points outside the package from a tsup chunk in `dist/`. It now finds the package root by the nearest `package.json` named `@titan-design/explainer`, through the new `pageSourceFrom(dir)`.
- e391ff9: The qa stage reports `narration-facts`: each number a beat shows on screen and each name its headline claims must be heard in that beat's narration. Spoken and written forms count as one value ("40%" is "forty percent", "1.2k" is "twelve hundred"), and a value rounded to two significant figures counts as said. Axis ends, step markers, beat and item numbers, citations, and years outside a headline are left out. A chart counts only its largest value. The check reports and does not gate; `NARRATION_FACTS_GATE` in `qa/gate-profile.ts` makes it a gate. The qa stage version moves to x10j. L1-cold now takes `assertions` (script/v1 `visual.assertion` by beat) and asks, for each beat, which spoken words carry the on-screen claim. Those scores are recorded under kind `assertion` and are not counted in `undefined_items`.
- 349a405: `STAGE_VERSIONS` now lists one stage per line, so a version bump is a one-line diff. The values are unchanged and no cache key moves; a test pins the keys and the layout.
- f799002: An unloaded font now fails `openCapturePage` with a `FontLoadError` that names each face and the font URLs the browser could not fetch. Resolve's build-time text check treats any throw from the check as an infrastructure fault, not a layer defect: the layer is not rebuilt, the reason reads "layer check could not run, not a layer defect", and a failed resolve stores the sources of every layer it built under `custom-layers-unbuilt` in the failed record. A new $0 font check on built layer sources (`@font-face`, font imports, `url()` to font files, remote font hosts, a `fontFamily` outside the `--font-family-*` tokens) rebuilds a layer once, naming the line and the theme tokens; the builder doctrine gains the same rule, which changes the builder's base prompt sha and so its build-cache keys.
- 505a3ca: Render keeps a beat's cue reveals when it fills from the `generated-slots` pin. A pinned beat whose derivation names a fallback (a button with no action draws as outro) now renders as that same kind, the one resolve drew, instead of dropping to the default list. Each cued bar of a bar chart grows on its own cue, and an uncued bar waits for the cue above it. A stat's count-up stops at its figure instead of showing the spring's overshoot. Text entrances (`enter` and `fadeUp`) rise and uncover at full colour instead of fading through colours under the contrast floor. A beat whose voice runs short now ends one second after its tail. It never goes under the 6 s beat floor or over its plan, and a held beat keeps its plan. The stage-fit scan no longer seeks backwards when a beat ends just past a half second. The tts stage is now `p6d` and render is `m10c10`.
- d800c7b: QA no longer treats a number as a counting figure when its element has no probed line box. Without a position, siblings of one element could not be told apart from one figure whose value changes, so a changing number went unjudged (TP-4496). The qa stage is bumped to `x11d`.
- a0e23c1: Q-D17 counts no cue on a kind that takes none (a claim-card), as qa's picture-change sees none move it, and its repair hint offers such a beat a move it can take: a split, or a list whose rows land on cues. heldS excuses no stretch, matching qa, so the Q-D18 hold hint names only beats Q-D17 passes. The script stage version moves to x21.
- dd4d1f8: The cue-less Q-D17 repair hint names the beat's word cap and a trim, and offers a split only when each piece keeps the beat floor, with the heldS and slow/ fact clauses a split must keep.
- 0e75dfd: The script stage now splits a cue-less claim-card whose one stretch runs past `pacing.pictureChangeFailS` on its sentence boundaries, at $0, and uses the split only as the repair's starting script. It does so when the split clears Q-D17 at no more failing rows than the seed. Every spoken word is kept in order, each piece keeps the beat floor, heldS stays on the last piece, and the first piece keeps the beat's id. The repair's failure list then names the job (a spoken link at each boundary, and a claim and chip per piece). The repaired script is kept only when it fails strictly fewer rows than the seed. A repair that leaves rows failing stores each candidate it tried (`candidate-split`, `candidate-repair-N`) and notes the failure list each round sent. Script stage version x23.
- aa362d7: The arch-map's map enters by rise instead of an opacity fade, so its step numbers are at full colour on the beat's first frames.
- 1f290c7: The stat, bar chart, graph, hook, list heading and outro templates enter and leave by rise and clip instead of an opacity fade, so their text is at full colour on every sampled frame. Bumps the render stage version.
- bba0db9: Template beats now light the element a later cue names. The fill emits `emphases` for a cue on an element it already drew: a list row or bar or stat figure named again, an arch-map node named again, an arch-map edge once both its ends have landed, or the claim of a claim-card (drawn and filled; the claim-card spec takes a `claim` cue target in a later slice). The timeline carries them as `emphases: {target, atS}[]`, and each template lights the named element with the arch-map token's treatment (a 25 % brand tint and a brand ring; a brand stroke under an edge) for the flow token's 0.8 s dwell, ramping 0.2 s each side. The change stays inside the named element's box. Render's stage version is bumped.
- 598cf01: `frameDiffs` no longer counts a one-frame codec blip as picture change (TP-4558). An h264 keyframe re-quantises a still picture for one frame, a few levels on a few hundred pixels, and the next frame returns to the picture exactly. That frame now reads as its predecessor, so the static-window gate sees one still instead of two short ones. A one-frame change of more than 12 levels, or one the next frame keeps, still counts. The explainer qa stage version moves to x11c.
- 172616e: The outro and button templates hold their text to the end of the video instead of clipping it out, and a stat card uncovers in place so its figure counts where it lands. Bumps the stage versions (render m10c18, script x39, rewrite x21, eval x22) because the outro no longer counts as closing motion in the Q-D22 still lint.
- f7c27de: The narration-facts gate hears a spelled number that leads a hyphenated compound ("twenty-cycle" says 20, "five-minute" says 5). The compound ends the number run, and "one-off" is not a count. Stage versions: script x41, rewrite x23, eval x24, qa x11g.
- aae2ef1: The reflection deposit is titled and keyed by the digest day the run gathered, not the day it ran, and a run from a later stage inherits that day from its base run. A run with no digest day files nothing and notes why. The exported text drops speech markup such as `[minutes](=time)`; citations stay. No stage version changes: reflection.md and the deposit are not stored artifacts.
- 5f50a9d: A later run on a base run (`explainer run --from <stage> --base <run>`) that names no `--profile` now keeps the base run's video type, as it already kept the base's gather. Before, such a replay voiced every beat in the default voice at the default rate, so a fresh resolve of a stored daily ran about 12 % longer than its base and its still stretches failed qa's static-window and picture-change gates. A `--profile` on the later run still wins. No stage version moves: tts already keys on the voice it speaks in.
- 729bd53: A verdict-card beat whose opening label has no `<call>: ` head and no chip now fills as a verdict-card, so the in-process page draws the verdict as the heading over its reasons instead of a list under the chapter label. The `call` slot is optional.
- c7ce2c8: Q-V5 counts the narrator's "we" and the viewer's "you" as on-subject and still flags a makers' "we"; Q-V7 no longer bans "let's". The planner guide tells the narrator it may say "you" and "we".
- 42ab93e: The script stage re-times a beat a few words over its word cap at no cost: it gets the seconds its words need, at most 2 s more, within the 20 s beat band, its block's longest airtime and the profile's longest runtime, and only when the draft then fails a strict subset of its plan faults. It runs before the plan retry counts faults, so a draft that only needs seconds makes no retry, and again after the last repair round. Each move is a stage note and the reported check `word-budget-retime`. The script stage version moves to x10.
- Updated dependencies [ff061ba]
- Updated dependencies [9386796]
- Updated dependencies [59db533]
- Updated dependencies [7d3a100]
- Updated dependencies [c1af4ba]
- Updated dependencies [73c018b]
- Updated dependencies [0523e9d]
- Updated dependencies [74ad076]
- Updated dependencies [81395d7]
- Updated dependencies [9411e94]
- Updated dependencies [dcbf00e]
- Updated dependencies [e391005]
- Updated dependencies [d0d51f1]
- Updated dependencies [f85e2ba]
- Updated dependencies [e8159b1]
- Updated dependencies [cca108a]
- Updated dependencies [b7c8320]
- Updated dependencies [581c26f]
- Updated dependencies [b458a20]
- Updated dependencies [83a5759]
- Updated dependencies [4ea511b]
- Updated dependencies [59b9c44]
- Updated dependencies [67eec51]
- Updated dependencies [381d771]
- Updated dependencies [31bb9da]
- Updated dependencies [6901057]
- Updated dependencies [e5528b6]
- Updated dependencies [a2a5565]
- Updated dependencies [49f729c]
- Updated dependencies [60c867c]
- Updated dependencies [2917ad8]
- Updated dependencies [d666020]
- Updated dependencies [7492819]
- Updated dependencies [211db45]
- Updated dependencies [54d25fc]
- Updated dependencies [eaa03c2]
- Updated dependencies [2256a3b]
- Updated dependencies [ea37315]
- Updated dependencies [e061751]
- Updated dependencies [f896485]
- Updated dependencies [91e0b45]
- Updated dependencies [292fbe9]
- Updated dependencies [ed8310b]
- Updated dependencies [fa9516b]
- Updated dependencies [26598f3]
- Updated dependencies [792265b]
- Updated dependencies [db5ea61]
- Updated dependencies [d14255f]
- Updated dependencies [45974cb]
- Updated dependencies [7afbca0]
- Updated dependencies [c84d450]
- Updated dependencies [8ba8338]
- Updated dependencies [0f082a2]
- Updated dependencies [5f2d9ed]
- Updated dependencies [d3d9a04]
- Updated dependencies [123f2d0]
- Updated dependencies [7b53127]
- Updated dependencies [dcaebb9]
- Updated dependencies [57a3af3]
- Updated dependencies [24f1577]
- Updated dependencies [0c1b636]
- Updated dependencies [b3209e3]
- Updated dependencies [1b1ce99]
- Updated dependencies [a773f6a]
- Updated dependencies [86b7703]
- Updated dependencies [c89daa1]
- Updated dependencies [b3f677b]
- Updated dependencies [13f4ff8]
- Updated dependencies [84d962e]
- Updated dependencies [6c2df6a]
- Updated dependencies [a5f2f40]
- Updated dependencies [2c20516]
- Updated dependencies [f33a768]
- Updated dependencies [014b439]
- Updated dependencies [75aad5d]
- Updated dependencies [580333c]
- Updated dependencies [2380fd4]
- Updated dependencies [7a34209]
- Updated dependencies [5993fba]
- Updated dependencies [3e0deea]
- Updated dependencies [5cd2a5a]
- Updated dependencies [cda1b03]
- Updated dependencies [7835f1b]
- Updated dependencies [fcc909b]
- Updated dependencies [938ede4]
- Updated dependencies [a20c348]
- Updated dependencies [9761039]
- Updated dependencies [54d376e]
- Updated dependencies [b38872f]
- Updated dependencies [f0447dc]
- Updated dependencies [8e60637]
- Updated dependencies [588a996]
- Updated dependencies [6e6cc79]
- Updated dependencies [7792f8b]
- Updated dependencies [9569f7b]
- Updated dependencies [ed29ec2]
- Updated dependencies [1ac2768]
- Updated dependencies [5a67a0b]
- Updated dependencies [cfdfb64]
- Updated dependencies [ff6fb95]
- Updated dependencies [423c9ce]
- Updated dependencies [f7b9e60]
- Updated dependencies [c58d555]
- Updated dependencies [6c3c967]
- Updated dependencies [98c0177]
- Updated dependencies [d9029a5]
- Updated dependencies [6d48afe]
- Updated dependencies [286b626]
- Updated dependencies [67aa361]
- Updated dependencies [a2df0c0]
- Updated dependencies [f0f5704]
- Updated dependencies [a2da8ac]
- Updated dependencies [25a175f]
- Updated dependencies [ceb951c]
- Updated dependencies [0648eab]
- Updated dependencies [0b09ff1]
- Updated dependencies [6525ba7]
- Updated dependencies [6683a46]
- Updated dependencies [ae8141d]
- Updated dependencies [f77d79d]
- Updated dependencies [5edd38d]
- Updated dependencies [9b42150]
- Updated dependencies [0cc47b8]
- Updated dependencies [9e475ec]
- Updated dependencies [ee5e742]
- Updated dependencies [ed23221]
- Updated dependencies [47ddf8d]
- Updated dependencies [fe5a2c5]
- Updated dependencies [49dfd8c]
- Updated dependencies [4ba0aa3]
- Updated dependencies [9f3a9af]
- Updated dependencies [a230498]
- Updated dependencies [d3bf3fb]
- Updated dependencies [a1a1adc]
- Updated dependencies [6413084]
- Updated dependencies [e172135]
- Updated dependencies [8436f35]
- Updated dependencies [8e09d50]
- Updated dependencies [81128da]
- Updated dependencies [d905ebb]
- Updated dependencies [709ab1e]
- Updated dependencies [9614680]
- Updated dependencies [6708067]
- Updated dependencies [fe806c0]
- Updated dependencies [63ccb71]
- Updated dependencies [cd8a1ce]
- Updated dependencies [c1f9297]
- Updated dependencies [646f4d7]
- Updated dependencies [5f33d7a]
- Updated dependencies [0108696]
- Updated dependencies [5f2b39f]
- Updated dependencies [538c0f7]
- Updated dependencies [3035536]
- Updated dependencies [77c8373]
- Updated dependencies [478b783]
- Updated dependencies [8e66971]
- Updated dependencies [565913d]
- Updated dependencies [5e34e3d]
- Updated dependencies [52dc7f3]
- Updated dependencies [869014a]
- Updated dependencies [869014a]
- Updated dependencies [10c117f]
- Updated dependencies [d130bd8]
- Updated dependencies [cb470f4]
- Updated dependencies [2f306ce]
- Updated dependencies [181c229]
- Updated dependencies [6d79a8b]
- Updated dependencies [db14121]
- Updated dependencies [5833044]
- Updated dependencies [fcb7e85]
- Updated dependencies [d46cbce]
- Updated dependencies [f799002]
- Updated dependencies [8bd93fc]
- Updated dependencies [36e0a48]
- Updated dependencies [598cf01]
- Updated dependencies [3d709d8]
- Updated dependencies [4b04b28]
- Updated dependencies [ae64085]
- Updated dependencies [4eb9812]
- Updated dependencies [30d9837]
- Updated dependencies [1b0c46a]
- Updated dependencies [1bc6431]
- Updated dependencies [449504e]
- Updated dependencies [84114b3]
- Updated dependencies [7e667af]
- Updated dependencies [e523bc9]
- Updated dependencies [a306c70]
- Updated dependencies [ad90aec]
- Updated dependencies [342c6ba]
- Updated dependencies [342c6ba]
- Updated dependencies [0100482]
- Updated dependencies [9028bd0]
- Updated dependencies [9396ce4]
- Updated dependencies [29062e0]
- Updated dependencies [9d74995]
- Updated dependencies [78ae7d9]
- Updated dependencies [20c93ed]
- Updated dependencies [4a2495f]
- Updated dependencies [8641981]
- Updated dependencies [0229ba6]
- Updated dependencies [8bfa004]
- Updated dependencies [ee64f09]
- Updated dependencies [2165cec]
- Updated dependencies [50fd2a5]
  - @titan-design/agent@0.7.0
  - @titan-design/agent-dispatch@0.10.0
  - @titan-design/github@0.12.0
  - @titan-design/code-graph@0.19.0
  - @titan-design/code-read@0.3.5
  - @titan-design/owner-queue@0.6.0
  - @titan-design/agent-protocol@0.10.0
  - @titan-design/evidence@0.5.0
  - @titan-design/workflow@0.14.0
  - @titan-design/frame-capture@0.2.0
  - @titan-design/session-read@0.17.0
  - @titan-design/render-qa@0.1.0
  - @titan-design/graph-layout@0.2.0
  - @titan-design/hitl@0.10.0
  - @titan-design/speech-g2p@0.2.0
  - @titan-design/speech-vet@0.1.1
  - @titan-design/store-sqlite@0.5.0
  - @titan-design/rpc-protocol@0.4.0
  - @titan-design/speech-stt@0.1.1
  - @titan-design/speech-tts@0.1.1
  - @titan-design/pm@0.5.0

## 0.2.1

### Patch Changes

- Updated dependencies [9914239]
- Updated dependencies [9914239]
- Updated dependencies [9914239]
- Updated dependencies [9914239]
- Updated dependencies [9914239]
- Updated dependencies [9914239]
  - @titan-design/agent-protocol@0.9.0
  - @titan-design/agent@0.6.1

## 0.2.0

### Minor Changes

- c3e4e51: Consume titan-design's visual router (TP-3606, TP-3597 S1c). `doctrine/visual-router.json` pins the router's patterns, type catalogue and per-type routing; `loadVisualRouter` parses it strictly. `sliceForStage` gives the plan stage the routing table in `routing`. A storyboard beat's new optional `kind` names a router type, and `buildPacket` adds that type's card as `visual`: its gap warning, the closest built type and its not-this list. The new `visual:gap-kind` L0 lint warns on a script beat whose `kind` is a gap type.

### Patch Changes

- bcd68e7: `gatherReview` reads review folders through `@titan-design/pm`'s `parseTopicsJudged`, `parseClaimsAudit`, `readTsv` and `readReviewPin`, and its local TSV reader is gone. A README that writes `- remote:` or `- head:` in lower case now resolves its pin instead of failing with E-PIN-UNKNOWN. Rows whose cell count differs from the header still warn W-BAD-ROW and are skipped.
- Updated dependencies [41fce70]
  - @titan-design/evidence@0.4.0

## 0.1.1

### Patch Changes

- 0f15195: Add the M3 prefilter route list (`explainRoutes`): beats that name three or more new items without explaining them, for the L1 item judge. Freeze the whole 75-beat v4 spike script as a fixture.

## 0.1.0

### Minor Changes

- 9f24b7f: Use the agent package's shared model-free Codex availability check, resolving the
  default CLI through PATH and validating required capabilities. codexUnavailable
  now returns a promise; CLI callers await it before starting the judge.
- 9010664: Add `placeTimelinePins`, which places each map segment's pins with graph-layout's `placePills` above the caption keep-out and writes every pin's box into the timeline, null when it has no clear spot (TP-2976).
- 60ec5f6: Add the explainer product scaffold: beats.json, digest.json and lexicon schemas, `buildPacket` and `attributeFindings` (TP-2611).
- 5af0c51: Add the repo-explainer preset surface: review-bundle/v1 and ExplainerFact schemas, gather diagnostic codes, and cite helpers (TP-2629).
- 4f1d1a4: Add the repo-explainer TSV fact parsers: topicFacts, ledgerFacts and claimFacts turn a review's topics, ledger and claims-audit TSVs into ExplainerFacts with E-COLUMNS and W-BAD-ROW diagnostics (TP-2629).
- 7759904: Add the repo-explainer SUMMARY, README entry-point and digest parsers that emit tour facts (TP-2629).
- 745d9e2: Add gatherReview: reads a finished repo review into a review-bundle/v1 and schema-checked ExplainerFacts (tour kinds included), refusing with every coded precondition diagnostic it finds (E-LABEL, E-UNREAD, E-PIN, E-CLONE, E-TOPICS, E-COLUMNS) and warning W-NO-PAIN on a repo-argument gather with no pain fact (TP-2629).
- 19efbdd: Add the craft doctrine registry (TP-2745 a): `doctrine/vocabulary.yaml`, `doctrine/evidence.tsv`, `loadDoctrine` and `checkDoctrine`, which reports missing evidence ids, grades the cited rows do not state, live code-checked rules in a prompt enforcement, unresolved `qrule` refs and scope errors.
- abc6160: Add `cameraStation` and `fitBox`: a 16:9 camera box around a beat's focus boxes that keeps them above the 83 % caption keep-out, serialised as `camera/<beat>.json` (TP-2790).
- dc1a5b9: Add the map track: `map_state` schema (optional per beat), `lintMapBeats` and `compileMapTimeline`, which resumes the map's last state when a beat re-enters it (TP-2791).
- f507146: Add the `script/v1` two-track script schema (`ScriptSchema`), `deriveEvalView`, `toMapBeats` and `migrateTourV0`, which migrates a spike tour and its render probe to v1 with `TODO:` placeholders (TP-2806).
- ea4017c: Add the eval data layer (`eval-store`, a TSV structure table and JSONL runs under the bench) and the `explainer eval l0` CLI that runs the deterministic checks over a script and records one row per rule (TP-2807).
- 3d013ac: Add the K2 history miner (`collect/history.ts`): `mineHistory` reads a local clone with git only and returns `history[]` and `decisions[]` whose why is quoted verbatim from a commit, plus `complete: false` for a shallow clone; `validateDecisions` rejects a decision whose sha is not a commit in the clone, whose what is not that commit's subject, whose why is not a quote, or whose alternative is not in the why. Git runs with a timeout, a scrubbed `GIT_*` environment and signature verification pinned off, and its log output is parsed NUL-delimited (TP-2808).
- 100c354: Add the Q-rule registry `doctrine/rules.yaml` (`rules/v1`, 55 rules with aliases, fields, check type and `owner_support`), its loader (`loadRuleRegistry`, `parseRuleRegistry`, `resolveRule`, `unimplementedL0Rules`), and make `explainer eval l0` validate the registry and default `--rules` to the shipped file (TP-2811).
- 0c9ded1: Add the L0 voice and flow lints (`voiceCheck`, `flowCheck`, rules Q-V* and Q-F*) over script beats and register them in `L0_CHECKS` (TP-2812).
- e747572: Add the L0 why, value and evidence lints (`whyCheck`, `evidenceCheck`) for Q-W1–Q-W6, Q-W8–Q-W10, Q-F3, Q-F12, Q-F13 and Q-E1–Q-E4, registered in `L0_CHECKS` (TP-2813).
- 4a0bf44: Add the L1 judge (`runL1`, with canaries) and the L2 viewer eval over versioned rubrics, plus the judge harness and CLI that run them against the eval store (TP-2814).
- 5f6d2c8: Add the owner session kit: `renderOwnerStoryboard` renders a script's narration and visual tracks side by side, `prepareOwnerSession` writes blind storyboards under a sealed key, and `recordOwnerSession` appends `owner.tsv` rows before it opens the key (TP-2815).
- fce872a: Add `toDiagramMapTimeline`, which converts the compiled map track into titan-design's `MapTimeline` keyframes. `message_in_flight` gains optional `untilCue` and `hopCues`, checked by the new `flow-hops`, `flow-replay`, `hop-fit` and `until-cue` lints (TP-2977).
- 183f513: Add the pace layer's item track: fromScriptV1 and fromSpikeScript project a script to PaceBeats (on-screen items, their role from CUE_KIND_ROLES, and which are new), readSpikeScript reads a spike script.json loosely and lists the fields it ignores, and readTiming reads heard durations from a words.json (TP-2978).
- 1f1e7fd: Add the pace lints as an L0 check: paceCheck (in L0_CHECKS) and paceRows emit Q-E7 (at most 4 new items a beat, error), Q-E8 (seconds a new item), Q-E9 (15 s between dense beats) and Q-E10 (new items a chapter minute, via chapterPace) as warnings; L0Input and runL0 take heard timing (TP-2979).
- 674684d: Add `explainer eval pace`, which runs only the pace lints on a spike script.json (`--format spike`, the default) or a strict script/v1 (`--format v1`), optionally with heard durations from `--timing`. It appends `structure.tsv` rows and an `L0-pace` run record, prints new items a minute per chapter, and exits 1 only when an error row fails. `explainer eval l0` gains `--timing` too (TP-2981).
- ca107ef: Add the streamed cold-viewer probe core: runCold plays a script to a fresh viewer one chapter per call, carrying only the viewer's three-line summary, asks questions generated from the item track (what and why of each new item, odd one out of each list beat, each invariant) plus one canary item per chapter, scores 0/1/2 against verbatim quotes from that chapter, and reports undefined items per chapter minute (TP-2983).
- a279343: Add `explainer eval cold`, the cold-viewer probe for Q-E6. It reads a spike or script/v1 file the way `eval pace` does, streams it to a fresh viewer one chapter per call through the configured judge, and runs three times by default. Each run appends `cold-scores.tsv`, `cold-chapters.tsv`, `canaries.tsv` and an `L1-cold` run record keyed by an `eval_version` that includes the judge's identity. Q-E6 is now cited by `rubrics/l1-cold.md`. A cold run's canary result now names the `relay-` item the viewer was asked about, and a label with no word timing is shown at an unknown second rather than from the beat's start (TP-2984).
- fd902e1: Add `explainer eval calibrate` and its core: LabelsSchema reads a labels/v1 labelled set (v4's ships as a fixture), and calibrate scores structure rows against it, giving precision and recall per check with borderline labels counted as neither, plus recall on the owner-named beats over error-severity rows (TP-2985).

### Patch Changes

- 0dcf56f: Add `sliceForStage` and `findPromptLeaks` (TP-2745 b). `sliceForStage` returns the craft rules one pipeline stage loads for a video type, audience and beats, and never puts a code-enforced rule in prompt, base or packet prose. `findPromptLeaks` flags prompt text that names a code-enforced doctrine rule, or a Q-rule whose L0 is implemented, by id, alias or exact text.
- 69cb18c: `mineHistory` and `validateDecisions` no longer lazily fetch from a partial clone's promisor remote: they pin `protocol.allow=never` and set `GIT_NO_LAZY_FETCH=1` and an empty `GIT_ALLOW_PROTOCOL`, so a treeless clone fails closed instead of running the transport command its own config names (TP-2871).
- 03964a9: Warn on stderr for each rule-claimed L0 check id that `eval l0` never emits, and add `--fail-on-ghosts` to exit non-zero on them.
- 19175ba: Read the pipeline-explainer spike script as a hold-out pace fixture: eleven more cue kinds, an optional `map_state.map` with labels from a single top-level `map`, and `labels/v1` sets with no owner-named beats.
- Updated dependencies [108b7f4]
- Updated dependencies [9f24b7f]
- Updated dependencies [dcc6957]
- Updated dependencies [9009fb3]
- Updated dependencies [3cc0993]
- Updated dependencies [9010664]
- Updated dependencies [4d3f8a8]
- Updated dependencies [29d00e7]
- Updated dependencies [a79cffd]
- Updated dependencies [5cd4f1b]
- Updated dependencies [abadd64]
- Updated dependencies [e1b38f5]
- Updated dependencies [8b35cfc]
- Updated dependencies [d3f133d]
- Updated dependencies [db712f5]
- Updated dependencies [255af30]
- Updated dependencies [375ef5d]
- Updated dependencies [d3fccc4]
- Updated dependencies [daf68da]
- Updated dependencies [d5adf04]
- Updated dependencies [d3d2bdb]
- Updated dependencies [d609dcb]
- Updated dependencies [73799b3]
- Updated dependencies [29ed958]
  - @titan-design/agent@0.6.0
  - @titan-design/graph-layout@0.1.0
  - @titan-design/speech-vet@0.1.0
  - @titan-design/agent-protocol@0.8.0
  - @titan-design/evidence@0.3.0
